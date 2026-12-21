from fastapi import APIRouter, HTTPException, Query, status
from typing import List, Optional
import os
from datetime import datetime
import httpx

from ..automation import automation_stats, procesar_alquileres_vencidos
from ..database import get_db, get_next_sequence_value
from ..kafka_producer import publicar_evento_alquiler
from ..schemas import AlquilerCreate, AlquilerUpdate, AlquilerResponse

router = APIRouter(prefix="/api/alquileres", tags=["Alquileres"])

HABITACIONES_SERVICE_URL = os.getenv("HABITACIONES_SERVICE_URL", "http://localhost:8001")
HUESPEDES_SERVICE_URL = os.getenv("HUESPEDES_SERVICE_URL", "http://localhost:8082")

def extraer_datos_huesped(raw_huesped):
    """
    Desempaqueta el payload si el microservicio de huéspedes lo retorna envuelto en ApiResponse:
    { "success": true, "message": "...", "data": { ... } }
    """
    if isinstance(raw_huesped, dict) and "data" in raw_huesped and raw_huesped["data"] is not None:
        return raw_huesped["data"]
    return raw_huesped

def format_doc(doc, habitacion=None, huesped=None):
    return {
        "id": doc.get("id"),
        "habitacion_id": doc.get("habitacion_id"),
        "huesped_id": doc.get("huesped_id"),
        "fecha_inicio": str(doc.get("fecha_inicio")),
        "fecha_fin": str(doc.get("fecha_fin")) if doc.get("fecha_fin") else None,
        "monto": float(doc.get("monto")),
        "estado": doc.get("estado"),
        "created_at": str(doc.get("created_at")),
        "habitacion_detalle": habitacion,
        "huesped_detalle": extraer_datos_huesped(huesped) if huesped else None
    }

# RN04: Endpoint para verificar si una habitación tiene un alquiler activo/vigente
@router.get("/activos/habitacion/{habitacion_id}", summary="Verificar si habitación tiene alquiler activo (RN04)")
def tiene_alquiler_activo_habitacion(habitacion_id: int):
    db = get_db()
    count = db.alquileres.count_documents({
        "habitacion_id": habitacion_id,
        "estado": "vigente"
    })
    return {"habitacion_id": habitacion_id, "tieneAlquilerActivo": count > 0}

# RN04: Endpoint para verificar si un huésped tiene un alquiler activo/vigente
@router.get("/activos/huesped/{huesped_id}", summary="Verificar si huésped tiene alquiler activo (RN04)")
def tiene_alquiler_activo_huesped(huesped_id: int):
    db = get_db()
    count = db.alquileres.count_documents({
        "huesped_id": huesped_id,
        "estado": "vigente"
    })
    return {"huesped_id": huesped_id, "tieneAlquilerActivo": count > 0}

# RF07: Consultar los alquileres registrados y su estado
@router.get("", response_model=List[AlquilerResponse], summary="Listar alquileres")
def listar_alquileres(
    estado: Optional[str] = Query(None, description="Filtrar por estado: vigente, finalizado, cancelado"),
    huesped_id: Optional[int] = Query(None, description="Filtrar por ID exacto del huésped"),
    huesped: Optional[str] = Query(None, description="Filtrar por nombre, apellido, DNI o ID del huésped"),
    incluir_detalles: bool = Query(True, description="Enriquecer respuesta con datos de habitaciones y huéspedes vía HTTP")
):
    db = get_db()
    filtro = {}
    if estado:
        filtro["estado"] = estado.lower()
    if huesped_id is not None:
        filtro["huesped_id"] = huesped_id

    cursor = db.alquileres.find(filtro).sort("id", 1)
    alquileres = list(cursor)

    termino_huesped = huesped.strip().lower() if huesped and huesped.strip() else None

    resultados = []
    with httpx.Client(timeout=4.0) as client:
        for alq in alquileres:
            hab_detalle = None
            hue_detalle = None
            if incluir_detalles or termino_huesped:
                try:
                    resp_h = client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alq['habitacion_id']}")
                    if resp_h.status_code == 200:
                        hab_detalle = resp_h.json()
                except Exception:
                    pass

                try:
                    resp_u = client.get(f"{HUESPEDES_SERVICE_URL}/api/huespedes/{alq['huesped_id']}")
                    if resp_u.status_code == 200:
                        hue_detalle = resp_u.json()
                except Exception:
                    pass

            doc_formateado = format_doc(
                alq,
                hab_detalle if incluir_detalles else None,
                hue_detalle if incluir_detalles else None
            )

            if termino_huesped:
                datos_hue = extraer_datos_huesped(hue_detalle) if isinstance(hue_detalle, dict) else {}
                if not isinstance(datos_hue, dict):
                    datos_hue = {}
                nombres = str(datos_hue.get("nombres") or "").lower()
                apellidos = str(datos_hue.get("apellidos") or "").lower()
                nombre_completo = f"{nombres} {apellidos}".strip()
                dni = str(datos_hue.get("dni") or "").lower()
                id_str = str(alq.get("huesped_id") or "")

                termino_id = termino_huesped.lstrip("#").replace("id:", "").replace("id", "").strip()
                es_busqueda_id = (
                    termino_huesped.startswith("#")
                    or termino_huesped.startswith("id")
                    or (termino_huesped.isdigit() and len(termino_huesped) <= 4)
                )

                if es_busqueda_id:
                    coincide = (termino_id == id_str)
                else:
                    coincide = (
                        termino_huesped in nombres
                        or termino_huesped in apellidos
                        or termino_huesped in nombre_completo
                        or termino_huesped in dni
                        or termino_huesped == id_str
                    )
                if not coincide:
                    continue

            resultados.append(doc_formateado)

    return resultados

# RF07: Consultar alquileres por ID de huésped
@router.get("/huesped/{huesped_id}", response_model=List[AlquilerResponse], summary="Listar alquileres por ID de huésped")
def listar_alquileres_por_huesped_id(
    huesped_id: int,
    estado: Optional[str] = Query(None, description="Filtrar por estado: vigente, finalizado, cancelado")
):
    return listar_alquileres(estado=estado, huesped_id=huesped_id, huesped=None, incluir_detalles=True)

# Automatizaciones: Estado del scheduler y ejecución manual de vencimientos
@router.get("/automatizaciones/estado", summary="Estado del scheduler automático de vencimientos")
def estado_automatizaciones():
    return automation_stats

@router.post("/automatizaciones/ejecutar-vencidos", summary="Ejecutar ahora el cierre automático de alquileres vencidos")
def ejecutar_vencidos_ahora():
    return procesar_alquileres_vencidos()

# RF07: Consultar un alquiler por ID
@router.get("/{id}", response_model=AlquilerResponse, summary="Consultar alquiler por ID")
def obtener_alquiler(
    id: int,
    incluir_detalles: bool = Query(True, description="Enriquecer respuesta con datos de habitaciones y huéspedes vía HTTP")
):
    db = get_db()
    doc = db.alquileres.find_one({"id": id})
    if not doc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Alquiler con ID {id} no encontrado"
        )

    hab_detalle = None
    hue_detalle = None
    if incluir_detalles:
        with httpx.Client(timeout=4.0) as client:
            try:
                resp_h = client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{doc['habitacion_id']}")
                if resp_h.status_code == 200:
                    hab_detalle = resp_h.json()
            except Exception:
                pass

            try:
                resp_u = client.get(f"{HUESPEDES_SERVICE_URL}/api/huespedes/{doc['huesped_id']}")
                if resp_u.status_code == 200:
                    hue_detalle = resp_u.json()
            except Exception:
                pass

    return format_doc(doc, hab_detalle, hue_detalle)

# RF06: Registrar un alquiler asociando un huésped con una habitación disponible
@router.post("", response_model=AlquilerResponse, status_code=status.HTTP_201_CREATED, summary="Registrar nuevo alquiler")
def crear_alquiler(payload: AlquilerCreate):
    db = get_db()

    # Validación RN05 ya se ejecuta en el esquema Pydantic (fecha_fin >= fecha_inicio)

    with httpx.Client(timeout=5.0) as client:
        # 1. Validar existencia y estado activo del huésped en huespedes-service
        try:
            resp_huesped = client.get(f"{HUESPEDES_SERVICE_URL}/api/huespedes/{payload.huesped_id}")
            if resp_huesped.status_code == 404:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"El huésped con ID {payload.huesped_id} no existe en el sistema de huéspedes."
                )
            elif resp_huesped.status_code != 200:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Error al comunicar con el microservicio de huéspedes."
                )
            raw_huesped = resp_huesped.json()
            huesped_data = extraer_datos_huesped(raw_huesped)

            # Validar si el huésped está dado de baja lógica
            if huesped_data.get("estadoLogico") is False:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"El huésped ID {payload.huesped_id} se encuentra inactivo (dado de baja lógica). No se le puede registrar un alquiler."
                )
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"No se pudo conectar con el microservicio de huéspedes: {exc}"
            )

        # 2. Validar existencia y disponibilidad de la habitación en habitaciones-service (RN01)
        try:
            resp_hab = client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{payload.habitacion_id}")
            if resp_hab.status_code == 404:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail=f"La habitación con ID {payload.habitacion_id} no existe en el catálogo."
                )
            elif resp_hab.status_code != 200:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Error al comunicar con el microservicio de habitaciones."
                )
            hab_data = resp_hab.json()
        except httpx.RequestError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"No se pudo conectar con el microservicio de habitaciones: {exc}"
            )

        # RN01: Una habitación solo puede asociarse si su estado actual es 'disponible'
        if hab_data.get("estado", "").lower() != "disponible":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"RN01: La habitación {hab_data.get('numero')} no está disponible (Estado actual: '{hab_data.get('estado')}'). Solo habitaciones 'disponible' pueden alquilarse."
            )

        # 3. Calcular monto automáticamente si no se envió o es <= 0, usando tarifa real de habitaciones-service
        monto_final = payload.monto
        if monto_final is None or monto_final <= 0:
            precio_noche = float(hab_data.get("precio") or 0)
            if payload.fecha_fin and payload.fecha_fin > payload.fecha_inicio:
                noches = (payload.fecha_fin - payload.fecha_inicio).days
            else:
                noches = 1
            monto_final = round(noches * precio_noche, 2)

        # 4. Guardar el nuevo alquiler en MongoDB
        nuevo_id = get_next_sequence_value("alquiler_id")
        doc_alquiler = {
            "id": nuevo_id,
            "habitacion_id": payload.habitacion_id,
            "huesped_id": payload.huesped_id,
            "fecha_inicio": payload.fecha_inicio.isoformat(),
            "fecha_fin": payload.fecha_fin.isoformat() if payload.fecha_fin else None,
            "monto": float(monto_final),
            "estado": "vigente",
            "created_at": datetime.utcnow().isoformat()
        }
        db.alquileres.insert_one(doc_alquiler)

        # 4. RN02: Actualizar automáticamente el estado de la habitación a 'Ocupada'
        try:
            resp_patch = client.patch(
                f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{payload.habitacion_id}/estado",
                json={"estado": "Ocupada"}
            )
            if resp_patch.status_code != 200:
                # Compensación en caso de fallo
                db.alquileres.delete_one({"id": nuevo_id})
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="Fallo al sincronizar el estado de la habitación a 'Ocupada'. La transacción fue revertida."
                )
            hab_data_actualizada = resp_patch.json()
        except httpx.RequestError as exc:
            db.alquileres.delete_one({"id": nuevo_id})
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"Fallo de comunicación con habitaciones-service al actualizar estado: {exc}"
            )

    publicar_evento_alquiler("ALQUILER_CREADO", doc_alquiler, habitacion=hab_data_actualizada, huesped=huesped_data)
    return format_doc(doc_alquiler, hab_data_actualizada, huesped_data)

# RF08: Modificación y Actualización de Contratos activos (fechas de extensión, montos acordados)
@router.put("/{id}", response_model=AlquilerResponse, summary="Modificar contrato de alquiler activo (RF08)")
@router.patch("/{id}", response_model=AlquilerResponse, summary="Actualizar parámetros de alquiler activo (RF08)")
def actualizar_alquiler(id: int, payload: AlquilerUpdate):
    db = get_db()
    alquiler = db.alquileres.find_one({"id": id})
    if not alquiler:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Alquiler con ID {id} no encontrado"
        )

    if alquiler.get("estado") != "vigente":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="RF08: Solo se pueden modificar parámetros de un alquiler activo (en estado 'vigente')."
        )

    fecha_inicio_actual = (
        payload.fecha_inicio.isoformat()
        if payload.fecha_inicio is not None
        else alquiler.get("fecha_inicio")
    )
    fecha_fin_actual = (
        payload.fecha_fin.isoformat()
        if payload.fecha_fin is not None
        else alquiler.get("fecha_fin")
    )

    # RN05: La fecha de fin debe ser estrictamente posterior o igual a la fecha de inicio
    if fecha_fin_actual and fecha_inicio_actual and fecha_fin_actual < fecha_inicio_actual:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="RN05: La fecha de fin debe ser estrictamente posterior o igual a la fecha de inicio registrada."
        )

    if payload.monto is not None and payload.monto < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El monto acordado no puede ser negativo."
        )

    campos_actualizar = {}
    if payload.fecha_inicio is not None:
        campos_actualizar["fecha_inicio"] = payload.fecha_inicio.isoformat()
    if payload.fecha_fin is not None:
        campos_actualizar["fecha_fin"] = payload.fecha_fin.isoformat()
    if payload.monto is not None:
        campos_actualizar["monto"] = payload.monto
    if payload.estado is not None:
        campos_actualizar["estado"] = payload.estado.lower()

    if campos_actualizar:
        db.alquileres.update_one({"id": id}, {"$set": campos_actualizar})

    alquiler_actualizado = db.alquileres.find_one({"id": id})

    hab_detalle = None
    hue_detalle = None
    with httpx.Client(timeout=4.0) as client:
        try:
            resp_h = client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alquiler_actualizado['habitacion_id']}")
            if resp_h.status_code == 200:
                hab_detalle = resp_h.json()
        except Exception:
            pass

        try:
            resp_u = client.get(f"{HUESPEDES_SERVICE_URL}/api/huespedes/{alquiler_actualizado['huesped_id']}")
            if resp_u.status_code == 200:
                hue_detalle = resp_u.json()
        except Exception:
            pass

    publicar_evento_alquiler("ALQUILER_ACTUALIZADO", alquiler_actualizado, habitacion=hab_detalle, huesped=hue_detalle)
    return format_doc(alquiler_actualizado, hab_detalle, hue_detalle)

# RF08 & RN03: Finalizar alquiler y liberar habitación a 'Disponible'
@router.patch("/{id}/finalizar", response_model=AlquilerResponse, summary="Finalizar alquiler (RN03: Libera habitación)")
def finalizar_alquiler(id: int):
    db = get_db()
    alquiler = db.alquileres.find_one({"id": id})
    if not alquiler:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Alquiler con ID {id} no encontrado"
        )

    if alquiler.get("estado") == "finalizado":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El alquiler ya se encuentra en estado 'finalizado'."
        )

    # Actualizar estado a finalizado
    db.alquileres.update_one(
        {"id": id},
        {"$set": {"estado": "finalizado", "fecha_fin": datetime.utcnow().date().isoformat()}}
    )
    alquiler_actualizado = db.alquileres.find_one({"id": id})

    # RN03: Al finalizar un alquiler, el estado de la habitación debe actualizarse a 'Disponible'
    hab_detalle = None
    with httpx.Client(timeout=5.0) as client:
        try:
            resp = client.patch(
                f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alquiler['habitacion_id']}/estado",
                json={"estado": "Disponible"}
            )
            if resp.status_code == 200:
                hab_detalle = resp.json()
        except httpx.RequestError as exc:
            print(f"[alquileres-service] Advertencia: No se pudo actualizar estado de habitación {alquiler['habitacion_id']} a 'Disponible': {exc}")

    publicar_evento_alquiler("ALQUILER_FINALIZADO", alquiler_actualizado, habitacion=hab_detalle)
    return format_doc(alquiler_actualizado, hab_detalle)

# Cancelar alquiler
@router.patch("/{id}/cancelar", response_model=AlquilerResponse, summary="Cancelar alquiler")
def cancelar_alquiler(id: int):
    db = get_db()
    alquiler = db.alquileres.find_one({"id": id})
    if not alquiler:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Alquiler con ID {id} no encontrado"
        )

    db.alquileres.update_one({"id": id}, {"$set": {"estado": "cancelado"}})
    alquiler_actualizado = db.alquileres.find_one({"id": id})

    # Liberar habitación si estaba vigente
    hab_detalle = None
    if alquiler.get("estado") == "vigente":
        with httpx.Client(timeout=5.0) as client:
            try:
                resp = client.patch(
                    f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alquiler['habitacion_id']}/estado",
                    json={"estado": "Disponible"}
                )
                if resp.status_code == 200:
                    hab_detalle = resp.json()
            except Exception:
                pass

    publicar_evento_alquiler("ALQUILER_CANCELADO", alquiler_actualizado, habitacion=hab_detalle)
    return format_doc(alquiler_actualizado, hab_detalle)
