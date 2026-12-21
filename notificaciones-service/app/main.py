import json
import os
import threading
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Deque, Dict, List, Optional

from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from kafka import KafkaConsumer
from pymongo import MongoClient

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "kafka:29092")
KAFKA_TOPIC_ALQUILERES = os.getenv("KAFKA_TOPIC_ALQUILERES", "hotel-alquileres-eventos")
KAFKA_GROUP_ID = os.getenv("KAFKA_GROUP_ID", "hotel-notificaciones-group")
MONGO_URI = os.getenv("MONGO_URI", "mongodb://db-alquileres:27017")
DB_NAME = os.getenv("DB_NAME", "db_notificaciones")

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


def _construir_mensaje_notificacion(payload: Dict[str, Any]) -> str:
    evento = str(payload.get("evento") or "EVENTO")
    alq_id = payload.get("alquiler_id")
    hue_id = payload.get("huesped_id")
    hab_id = payload.get("habitacion_id")
    monto = payload.get("monto")

    mensajes = {
        "ALQUILER_CREADO": (
            f"Confirmación automática: Alquiler #{alq_id} registrado para Huésped #{hue_id} "
            f"(Habitación #{hab_id}) por S/. {monto}."
        ),
        "ALQUILER_ACTUALIZADO": (
            f"Actualización de contrato: Alquiler #{alq_id} (Huésped #{hue_id}) modificado."
        ),
        "ALQUILER_FINALIZADO": (
            f"Check-out completado: Alquiler #{alq_id} finalizado. Habitación #{hab_id} liberada."
        ),
        "ALQUILER_AUTO_FINALIZADO": (
            f"Cierre automático por vencimiento (Scheduler): Alquiler #{alq_id} finalizado "
            f"automáticamente y Habitación #{hab_id} liberada."
        ),
        "ALQUILER_CANCELADO": (
            f"Cancelación procesada: Alquiler #{alq_id} del Huésped #{hue_id} fue cancelado."
        ),
    }
    return mensajes.get(evento, f"Evento '{evento}' procesado para alquiler #{alq_id}.")


def _guardar_notificacion(payload: Dict[str, Any]) -> None:
    registro = {
        "evento": payload.get("evento", "DESCONOCIDO"),
        "alquiler_id": payload.get("alquiler_id"),
        "huesped_id": payload.get("huesped_id"),
        "habitacion_id": payload.get("habitacion_id"),
        "estado_alquiler": payload.get("estado"),
        "monto": payload.get("monto"),
        "mensaje": _construir_mensaje_notificacion(payload),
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
        "notificaciones y trazabilidad automática sin intervención humana."
    ),
    version="1.0.0",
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
