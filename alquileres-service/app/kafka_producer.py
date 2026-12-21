import json
import os
from datetime import datetime
from typing import Any, Dict, Optional

from kafka import KafkaProducer

KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "kafka:29092")
KAFKA_TOPIC_ALQUILERES = os.getenv("KAFKA_TOPIC_ALQUILERES", "hotel-alquileres-eventos")

_producer: Optional[KafkaProducer] = None


def _get_producer() -> Optional[KafkaProducer]:
    global _producer
    if _producer is not None:
        return _producer
    try:
        _producer = KafkaProducer(
            bootstrap_servers=[s.strip() for s in KAFKA_BOOTSTRAP_SERVERS.split(",") if s.strip()],
            value_serializer=lambda v: json.dumps(v, default=str).encode("utf-8"),
            key_serializer=lambda k: str(k).encode("utf-8") if k is not None else None,
            request_timeout_ms=2500,
            max_block_ms=2500,
        )
        return _producer
    except Exception as exc:
        print(f"[alquileres-service] Advertencia Kafka no disponible ({KAFKA_BOOTSTRAP_SERVERS}): {exc}")
        return None


def publicar_evento_alquiler(
    evento: str,
    alquiler: Dict[str, Any],
    habitacion: Optional[Dict[str, Any]] = None,
    huesped: Optional[Dict[str, Any]] = None,
) -> bool:
    """Publica un evento de ciclo de vida del alquiler en Kafka con datos legibles y degradación elegante."""
    producer = _get_producer()
    if producer is None:
        return False

    hab_numero = habitacion.get("numero") if isinstance(habitacion, dict) else None
    hab_desc = habitacion.get("descripcion") if isinstance(habitacion, dict) else None
    hue_nombre = None
    if isinstance(huesped, dict):
        hue_data = huesped.get("data") if isinstance(huesped.get("data"), dict) else huesped
        nombres = str(hue_data.get("nombres") or "").strip()
        apellidos = str(hue_data.get("apellidos") or "").strip()
        hue_nombre = f"{nombres} {apellidos}".strip() or None

    payload = {
        "evento": evento,
        "alquiler_id": alquiler.get("id"),
        "huesped_id": alquiler.get("huesped_id"),
        "huesped_nombre": hue_nombre,
        "habitacion_id": alquiler.get("habitacion_id"),
        "habitacion_numero": hab_numero,
        "habitacion_descripcion": hab_desc,
        "estado": alquiler.get("estado"),
        "monto": alquiler.get("monto"),
        "fecha_inicio": alquiler.get("fecha_inicio"),
        "fecha_fin": alquiler.get("fecha_fin"),
        "timestamp": datetime.utcnow().isoformat(),
    }

    try:
        future = producer.send(
            KAFKA_TOPIC_ALQUILERES,
            key=alquiler.get("id"),
            value=payload,
        )
        future.get(timeout=2.5)
        return True
    except Exception as exc:
        print(f"[alquileres-service] No se pudo publicar evento '{evento}' en Kafka: {exc}")
        return False
