import json
import os
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Deque, Dict, List, Optional

import httpx
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from kafka import KafkaConsumer
from pymongo import MongoClient

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "kafka:29092")
KAFKA_TOPIC_ALQUILERES = os.getenv("KAFKA_TOPIC_ALQUILERES", "hotel-alquileres-eventos")
KAFKA_GROUP_ID = os.getenv("KAFKA_GROUP_ID", "hotel-notificaciones-group")
MONGO_URI = os.getenv("MONGO_URI", "mongodb://db-alquileres:27017")
DB_NAME = os.getenv("DB_NAME", "db_notificaciones")
HABITACIONES_SERVICE_URL = os.getenv("HABITACIONES_SERVICE_URL", "http://habitaciones-service:8001")

_mongo_db = None
_recent_memory: Deque[Dict[str, Any]] = deque(maxlen=200)
_consumer_state: Dict[str, Any] = {
    "conectado_kafka": False,
    "topic": KAFKA_TOPIC_ALQUILERES,
    "group_id": KAFKA_GROUP_ID,
    "eventos_procesados": 0,
    "ultimo_evento_en": None,
    "ultimo_error": None,
}
_stop_flag = threading.Event()
_consumer_thread: Optional[threading.Thread] = None


def _get_mongo_db():
    global _mongo_db
    if _mongo_db is not None:
        return _mongo_db
    try:
        client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=2500)
        client.admin.command("ping")
        _mongo_db = client[DB_NAME]
        return _mongo_db
    except Exception:
        return None


def _resolver_habitacion_info(payload: Dict[str, Any]) -> Dict[str, Optional[str]]:
    """Obtiene el número real de habitación (ej. '201') desde el evento o consultando habitaciones-service."""
    numero = payload.get("habitacion_numero")
    desc = payload.get("habitacion_descripcion")
    hab_id = payload.get("habitacion_id")
    if numero:
        return {"numero": str(numero), "descripcion": desc}
    if hab_id is not None:
        try:
            with httpx.Client(timeout=2.5) as client:
                r = client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{hab_id}")
                if r.status_code == 200:
                    data = r.json()
                    return {
                        "numero": str(data.get("numero") or hab_id),
                        "descripcion": data.get("descripcion"),
                    }
        except Exception:
            pass
    return {"numero": str(hab_id) if hab_id is not None else "-", "descripcion": desc}


def _construir_etiqueta_cliente(evento: str) -> str:
    etiquetas = {
        "ALQUILER_CREADO": "Reserva Confirmada",
        "ALQUILER_ACTUALIZADO": "Estadía Actualizada",
        "ALQUILER_FINALIZADO": "Estadía Finalizada",
        "ALQUILER_AUTO_FINALIZADO": "Salida Completada",
        "ALQUILER_CANCELADO": "Reserva Cancelada",
    }
    return etiquetas.get(evento, "Actualización de Reserva")


def _construir_mensaje_amigable(payload: Dict[str, Any], hab_numero: str, hab_desc: Optional[str]) -> str:
    evento = str(payload.get("evento") or "EVENTO")
    fecha_inicio = payload.get("fecha_inicio") or "-"
    fecha_fin = payload.get("fecha_fin") or "sin fecha de salida"
    rango_fechas = f"del {fecha_inicio} al {fecha_fin}" if payload.get("fecha_fin") else f"desde el {fecha_inicio}"
    hab_texto = f"Habitación {hab_numero}" + (f" ({hab_desc})" if hab_desc else "")

    monto = payload.get("monto")
    monto_txt = f" por S/. {float(monto):.2f}" if monto is not None else ""

    mensajes = {
        "ALQUILER_CREADO": (
            f"Tu reserva en la {hab_texto} ({rango_fechas}) fue confirmada{monto_txt}. ¡Te esperamos en Aura Hotel!"
        ),
        "ALQUILER_ACTUALIZADO": (
            f"Se actualizaron las condiciones de tu estadía en la {hab_texto} ({rango_fechas}{monto_txt})."
        ),
        "ALQUILER_FINALIZADO": (
            f"Tu estadía en la {hab_texto} ({rango_fechas}) ha finalizado y la habitación quedó liberada. ¡Gracias por tu visita!"
        ),
        "ALQUILER_AUTO_FINALIZADO": (
            f"Tu estadía en la {hab_texto} ({rango_fechas}) finalizó automáticamente al cumplirse la fecha de salida. La habitación quedó disponible nuevamente."
        ),
        "ALQUILER_CANCELADO": (
            f"Tu reserva en la {hab_texto} ({rango_fechas}) fue cancelada y la habitación volvió a estar disponible."
        ),
    }
    return mensajes.get(evento, f"Actualización en tu reserva de la {hab_texto} ({rango_fechas}).")


def _guardar_notificacion(payload: Dict[str, Any]) -> None:
    hab_info = _resolver_habitacion_info(payload)
    hab_numero = hab_info["numero"] or "-"
    hab_desc = hab_info["descripcion"]
    evento = str(payload.get("evento") or "DESCONOCIDO")

    registro = {
        "evento": evento,
        "etiqueta": _construir_etiqueta_cliente(evento),
        "alquiler_id": payload.get("alquiler_id"),
        "huesped_id": payload.get("huesped_id"),
        "huesped_nombre": payload.get("huesped_nombre"),
        "habitacion_id": payload.get("habitacion_id"),
        "habitacion_numero": hab_numero,
        "habitacion_descripcion": hab_desc,
        "fecha_inicio": payload.get("fecha_inicio"),
        "fecha_fin": payload.get("fecha_fin"),
        "estado_alquiler": payload.get("estado"),
        "monto": payload.get("monto"),
        "mensaje": _construir_mensaje_amigable(payload, hab_numero, hab_desc),
        "evento_timestamp": payload.get("timestamp"),
        "procesado_en": datetime.utcnow().isoformat(),
        "origen": "kafka-consumer-automatico",
    }

    _recent_memory.appendleft(dict(registro))
    db = _get_mongo_db()
    if db is not None:
        try:
            db.notificaciones.insert_one(dict(registro))
        except Exception as exc:
            print(f"[notificaciones-service] Error guardando en MongoDB: {exc}")

    _consumer_state["eventos_procesados"] += 1
    _consumer_state["ultimo_evento_en"] = registro["procesado_en"]
    print(f"[notificaciones-service] {registro['mensaje']}")


def _kafka_consumer_loop() -> None:
    servers = [s.strip() for s in KAFKA_BOOTSTRAP_SERVERS.split(",") if s.strip()]
    while not _stop_flag.is_set():
        consumer = None
        try:
            consumer = KafkaConsumer(
                KAFKA_TOPIC_ALQUILERES,
                bootstrap_servers=servers,
                group_id=KAFKA_GROUP_ID,
                auto_offset_reset="earliest",
                enable_auto_commit=True,
                consumer_timeout_ms=2000,
                value_deserializer=lambda v: json.loads(v.decode("utf-8")),
            )
            _consumer_state["conectado_kafka"] = True
            _consumer_state["ultimo_error"] = None
            print(f"[notificaciones-service] Escuchando topic '{KAFKA_TOPIC_ALQUILERES}' en {servers}")

            while not _stop_flag.is_set():
                records = consumer.poll(timeout_ms=1000)
                for _, msgs in records.items():
                    for msg in msgs:
                        if isinstance(msg.value, dict):
                            _guardar_notificacion(msg.value)
        except Exception as exc:
            _consumer_state["conectado_kafka"] = False
            _consumer_state["ultimo_error"] = str(exc)
            print(f"[notificaciones-service] Reintentando conexión Kafka en 5s: {exc}")
            time.sleep(5)
        finally:
            if consumer is not None:
                try:
                    consumer.close()
                except Exception:
                    pass


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _consumer_thread
    _stop_flag.clear()
    _consumer_thread = threading.Thread(target=_kafka_consumer_loop, daemon=True)
    _consumer_thread.start()
    try:
        yield
    finally:
        _stop_flag.set()
        if _consumer_thread is not None:
            _consumer_thread.join(timeout=3)


app = FastAPI(
    title="Microservicio de Notificaciones y Auditoría (Consumidor Kafka)",
    description=(
        "Consumidor asíncrono del topic Kafka `hotel-alquileres-eventos` que genera "
        "notificaciones legibles y trazabilidad automática sin intervención humana."
    ),
    version="1.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/", tags=["Health"])
@app.get("/health", tags=["Health"])
def health():
    return {
        "service": "notificaciones-service",
        "status": "UP",
        "kafka_consumer": _consumer_state,
        "timestamp": datetime.utcnow().isoformat(),
    }


@app.get("/api/notificaciones/estado", tags=["Notificaciones"])
def estado_consumidor():
    return _consumer_state


@app.get("/api/notificaciones", tags=["Notificaciones"])
def listar_notificaciones(limit: int = Query(default=30, ge=1, le=200)) -> List[Dict[str, Any]]:
    db = _get_mongo_db()
    if db is not None:
        docs = list(db.notificaciones.find({}, {"_id": 0}).sort("procesado_en", -1).limit(limit))
        return docs
    return list(_recent_memory)[:limit]


@app.get("/api/notificaciones/huesped/{huesped_id}", tags=["Notificaciones"])
def listar_notificaciones_por_huesped(
    huesped_id: int,
    limit: int = Query(default=30, ge=1, le=200),
) -> List[Dict[str, Any]]:
    db = _get_mongo_db()
    if db is not None:
        docs = list(
            db.notificaciones.find({"huesped_id": huesped_id}, {"_id": 0})
            .sort("procesado_en", -1)
            .limit(limit)
        )
        return docs
    return [n for n in _recent_memory if n.get("huesped_id") == huesped_id][:limit]
