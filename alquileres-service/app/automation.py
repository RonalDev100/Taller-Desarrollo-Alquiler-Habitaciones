import asyncio
import os
from datetime import date, datetime
from typing import Any, Dict, List

import httpx

from .database import get_db
from .kafka_producer import publicar_evento_alquiler

HABITACIONES_SERVICE_URL = os.getenv("HABITACIONES_SERVICE_URL", "http://habitaciones-service:8001")
AUTO_FINALIZE_INTERVAL_SECONDS = int(os.getenv("AUTO_FINALIZE_INTERVAL_SECONDS", "30"))

automation_stats: Dict[str, Any] = {
    "scheduler_activo": False,
    "intervalo_segundos": AUTO_FINALIZE_INTERVAL_SECONDS,
    "ultima_ejecucion": None,
    "ejecuciones_totales": 0,
    "total_auto_finalizados": 0,
    "ultimos_finalizados_ids": [],
    "ultimo_error": None,
}


def procesar_alquileres_vencidos() -> Dict[str, Any]:
    """
    Revisa alquileres en estado 'vigente' cuya fecha_fin ya venció (< hoy).
    Los pasa automáticamente a 'finalizado', libera la habitación a 'Disponible'
    y publica 'ALQUILER_AUTO_FINALIZADO' en Kafka sin intervención humana.
    """
    db = get_db()
    hoy_iso = date.today().isoformat()
    ahora_iso = datetime.utcnow().isoformat()

    vencidos = list(
        db.alquileres.find(
            {
                "estado": "vigente",
                "fecha_fin": {"$ne": None, "$lt": hoy_iso},
            }
        )
    )

    finalizados_ids: List[int] = []
    if vencidos:
        with httpx.Client(timeout=5.0) as client:
            for alq in vencidos:
                alq_id = alq["id"]
                db.alquileres.update_one(
                    {"id": alq_id, "estado": "vigente"},
                    {
                        "$set": {
                            "estado": "finalizado",
                            "auto_finalizado": True,
                            "finalizado_at": ahora_iso,
                        }
                    },
                )
                alquiler_actualizado = db.alquileres.find_one({"id": alq_id})

                hab_info = None
                try:
                    resp_hab = client.patch(
                        f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alq['habitacion_id']}/estado",
                        json={"estado": "Disponible"},
                    )
                    if resp_hab.status_code == 200:
                        hab_info = resp_hab.json()
                except Exception as exc:
                    print(
                        f"[alquileres-scheduler] Error al liberar habitación {alq['habitacion_id']}: {exc}"
                    )

                if alquiler_actualizado:
                    publicar_evento_alquiler("ALQUILER_AUTO_FINALIZADO", alquiler_actualizado, habitacion=hab_info)
                finalizados_ids.append(alq_id)

    automation_stats["ultima_ejecucion"] = ahora_iso
    automation_stats["ejecuciones_totales"] += 1
    automation_stats["total_auto_finalizados"] += len(finalizados_ids)
    if finalizados_ids:
        automation_stats["ultimos_finalizados_ids"] = (
            finalizados_ids + automation_stats["ultimos_finalizados_ids"]
        )[:10]
    automation_stats["ultimo_error"] = None

    return {
        "fecha_corte": hoy_iso,
        "procesados": len(finalizados_ids),
        "ids_auto_finalizados": finalizados_ids,
        "ejecutado_en": ahora_iso,
    }


async def scheduler_loop(stop_event: asyncio.Event) -> None:
    """Bucle en segundo plano que ejecuta la automatización periódica de vencimientos."""
    automation_stats["scheduler_activo"] = True
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(procesar_alquileres_vencidos)
        except Exception as exc:
            automation_stats["ultimo_error"] = str(exc)
            print(f"[alquileres-scheduler] Error en ciclo automático: {exc}")

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=AUTO_FINALIZE_INTERVAL_SECONDS)
        except asyncio.TimeoutError:
            continue
    automation_stats["scheduler_activo"] = False
