import asyncio
import json
import os
from datetime import datetime
from typing import Dict, Optional

import httpx
from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request, Security, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.security import APIKeyHeader
from pydantic import BaseModel

from .auth import (
    TOKEN_BLACKLIST,
    authenticate_user,
    create_access_token,
    require_role,
    revoke_token,
    verify_jwt_token,
)

API_KEY = os.getenv("API_KEY", "clave2026")
HABITACIONES_SERVICE_URL = os.getenv("HABITACIONES_SERVICE_URL", "http://habitaciones-service:8001")
HUESPEDES_SERVICE_URL = os.getenv("HUESPEDES_SERVICE_URL", "http://huespedes-service:8082")
ALQUILERES_SERVICE_URL = os.getenv("ALQUILERES_SERVICE_URL", "http://alquileres-service:3003")
NOTIFICACIONES_SERVICE_URL = os.getenv("NOTIFICACIONES_SERVICE_URL", "http://notificaciones-service:8002")

SERVICE_TARGETS = {
    "habitaciones": HABITACIONES_SERVICE_URL,
    "huespedes": HUESPEDES_SERVICE_URL,
    "alquileres": ALQUILERES_SERVICE_URL,
    "notificaciones": NOTIFICACIONES_SERVICE_URL,
}

HEALTH_ENDPOINTS = {
    "habitaciones": f"{HABITACIONES_SERVICE_URL}/health",
    "huespedes": f"{HUESPEDES_SERVICE_URL}/api/huespedes?soloActivos=true",
    "alquileres": f"{ALQUILERES_SERVICE_URL}/health",
    "notificaciones": f"{NOTIFICACIONES_SERVICE_URL}/health",
}

api_key_header = APIKeyHeader(name="X-API-KEY", auto_error=False)


class LoginRequest(BaseModel):
    username: str
    password: str


def verify_api_key(x_api_key: Optional[str] = Security(api_key_header)) -> str:
    """Valida la cabecera obligatoria X-API-KEY; bloquea con 403 Forbidden si falta o es incorrecta."""
    if not x_api_key or x_api_key != API_KEY:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado: cabecera X-API-KEY faltante o inválida.",
        )
    return x_api_key


app = FastAPI(
    title="API Gateway - Aura Hotel (UNU)",
    description=(
        "Puerta de enlace única que unifica, enruta y protege los microservicios de "
        "Habitaciones (:8001), Huéspedes (:8082), Alquileres (:3003) y Notificaciones Kafka (:8002) "
        "mediante X-API-KEY, JWT Authorizer con RBAC y Blacklist en memoria."
    ),
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _extraer_datos_huesped(raw_huesped):
    if isinstance(raw_huesped, dict) and "data" in raw_huesped and raw_huesped["data"] is not None:
        return raw_huesped["data"]
    return raw_huesped


async def _proxy_request(
    request: Request,
    target_base_url: str,
    target_path: str,
    claims: Optional[Dict] = None,
    override_query: Optional[Dict[str, str]] = None,
) -> Response:
    """Reenvía la petición HTTP al microservicio correspondiente preservando método, query y cuerpo."""
    url = f"{target_base_url}{target_path}"
    body = await request.body()
    headers = {}
    content_type = request.headers.get("content-type")
    if content_type:
        headers["content-type"] = content_type
    if claims:
        headers["X-User-Name"] = str(claims.get("username") or claims.get("sub") or "")
        headers["X-User-Role"] = str(claims.get("role") or "")

    params = override_query if override_query is not None else request.query_params

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            upstream = await client.request(
                method=request.method,
                url=url,
                params=params,
                content=body if body else None,
                headers=headers,
            )
    except httpx.RequestError as exc:
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={
                "detail": "Servicio destino no disponible temporalmente.",
                "error": str(exc),
                "target": target_base_url,
            },
        )

    response_headers = {}
    upstream_ct = upstream.headers.get("content-type")
    if upstream_ct:
        response_headers["content-type"] = upstream_ct

    return Response(
        content=upstream.content,
        status_code=upstream.status_code,
        headers=response_headers,
    )


async def _verificar_propiedad_alquiler(alquiler_id: int, huesped_id_token: Optional[int]) -> Dict:
    """Verifica que el alquiler consultado/cancelado pertenezca al cliente autenticado."""
    if huesped_id_token is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="El usuario cliente no tiene un huesped_id asociado.",
        )
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.get(
                f"{ALQUILERES_SERVICE_URL}/api/alquileres/{alquiler_id}",
                params={"incluir_detalles": False},
            )
    except httpx.RequestError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No se pudo validar propiedad del alquiler con alquileres-service.",
        )

    if resp.status_code == 404:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Alquiler {alquiler_id} no encontrado.")
    if resp.status_code != 200:
        raise HTTPException(status_code=resp.status_code, detail="Error al consultar alquileres-service.")

    data = resp.json()
    if data.get("huesped_id") != huesped_id_token:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado: solo puedes operar sobre tus propios alquileres.",
        )
    return data


@app.get("/", tags=["Gateway"])
@app.get("/health", tags=["Gateway"])
def gateway_health():
    return {
        "service": "api-gateway",
        "status": "UP",
        "port": 8000,
        "auth": "X-API-KEY + JWT Authorizer obligatorio con RBAC y Blacklist (jti) en memoria",
        "routes": {
            "/api/habitaciones": HABITACIONES_SERVICE_URL,
            "/api/huespedes": HUESPEDES_SERVICE_URL,
            "/api/alquileres": ALQUILERES_SERVICE_URL,
            "/api/notificaciones": NOTIFICACIONES_SERVICE_URL,
        },
        "timestamp": datetime.utcnow().isoformat(),
    }


async def _check_single_service(client: httpx.AsyncClient, name: str, url: str) -> dict:
    start = asyncio.get_running_loop().time()
    try:
        resp = await client.get(url)
        latency_ms = round((asyncio.get_running_loop().time() - start) * 1000)
        online = resp.status_code < 500
        return {
            "service": name,
            "status": "ONLINE" if online else "OFFLINE",
            "status_code": resp.status_code,
            "latency_ms": latency_ms,
        }
    except Exception:
        return {
            "service": name,
            "status": "OFFLINE",
            "status_code": None,
            "latency_ms": None,
        }


# ==========================================
# JWT Authorizer (Login, Perfil, Blacklist)
# ==========================================
@app.post("/auth/login", tags=["JWT Authorizer"])
def login(
    credentials: Optional[LoginRequest] = Body(default=None),
    username: Optional[str] = Query(default=None, description="Nombre de usuario (si no se envía JSON)"),
    password: Optional[str] = Query(default=None, description="Contraseña (si no se envía JSON)"),
):
    """Autentica usuario y contraseña y emite un JWT firmado con HS256 y jti único."""
    user_input = credentials.username if credentials else username
    pass_input = credentials.password if credentials else password

    if not user_input or not pass_input:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Debe enviar 'username' y 'password'.",
        )

    user = authenticate_user(user_input, pass_input)
    return create_access_token(
        username=user["username"],
        role=user["role"],
        huesped_id=user.get("huesped_id"),
        nombre=user.get("nombre"),
    )


@app.post("/auth/logout", tags=["JWT Authorizer"])
def logout(claims: Dict = Depends(verify_jwt_token)):
    """Revoca el token actual agregando su jti a la lista negra en memoria."""
    jti = revoke_token(claims)
    return {
        "message": "Sesión cerrada correctamente. Token agregado a la lista negra.",
        "jti": jti,
        "blacklist_size": len(TOKEN_BLACKLIST),
    }


@app.get("/auth/blacklist", tags=["JWT Authorizer"])
def ver_blacklist(claims: Dict = Depends(require_role("admin", "recepcionista"))):
    """Permite inspeccionar los jti revocados en memoria (solo admin/recepcionista)."""
    return {
        "blacklist_size": len(TOKEN_BLACKLIST),
        "revoked_jtis": sorted(TOKEN_BLACKLIST),
    }


@app.get("/api/perfil", tags=["JWT Authorizer"])
def obtener_perfil(claims: Dict = Depends(verify_jwt_token)):
    """Devuelve el perfil del usuario autenticado por el JWT Authorizer."""
    return {
        "message": "Acceso autorizado al perfil",
        "usuario": {
            "username": claims.get("username") or claims.get("sub"),
            "nombre": claims.get("nombre"),
            "role": claims.get("role"),
            "huesped_id": claims.get("huesped_id"),
            "jti": claims.get("jti"),
            "exp": claims.get("exp"),
        },
    }


@app.delete("/api/admin/borrar-sistema", tags=["JWT Authorizer"])
def borrar_sistema_admin(claims: Dict = Depends(require_role("admin"))):
    """Endpoint administrativo protegido exclusivamente para rol 'admin'."""
    return {
        "message": "Operación administrativa autorizada y ejecutada.",
        "admin": claims.get("username") or claims.get("sub"),
        "role": claims.get("role"),
    }


# ==========================================
# Gateway Health & Agregación
# ==========================================
@app.get(
    "/api/gateway/health",
    tags=["Gateway"],
    dependencies=[Depends(verify_api_key), Depends(require_role("admin", "recepcionista"))],
)
async def consolidated_health():
    """Consulta en paralelo el estado de los microservicios (solo admin/recepcionista)."""
    async with httpx.AsyncClient(timeout=4.0) as client:
        checks = await asyncio.gather(
            *(_check_single_service(client, name, url) for name, url in HEALTH_ENDPOINTS.items())
        )
    return {
        "gateway": "ONLINE",
        "services": {item["service"]: item for item in checks},
        "timestamp": datetime.utcnow().isoformat(),
    }


@app.get(
    "/api/gateway/health/{service_name}",
    tags=["Gateway"],
    dependencies=[Depends(verify_api_key), Depends(require_role("admin", "recepcionista"))],
)
async def single_service_health(service_name: str):
    url = HEALTH_ENDPOINTS.get(service_name.lower())
    if not url:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Servicio desconocido.")
    async with httpx.AsyncClient(timeout=4.0) as client:
        return await _check_single_service(client, service_name.lower(), url)


@app.get(
    "/api/alquileres-detalle/{alquiler_id}",
    tags=["Gateway Agregación"],
    dependencies=[Depends(verify_api_key)],
)
async def alquiler_agregado_con_degradacion(
    alquiler_id: int,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    """
    Endpoint agregado: consulta alquiler, habitación y huésped en paralelo.
    Aplica degradación elegante (try/except) y controla que un cliente solo vea sus alquileres.
    """
    async with httpx.AsyncClient(timeout=4.0) as client:
        try:
            resp_alq = await client.get(
                f"{ALQUILERES_SERVICE_URL}/api/alquileres/{alquiler_id}",
                params={"incluir_detalles": False},
            )
        except httpx.RequestError:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="El microservicio de alquileres no está disponible temporalmente.",
            )

        if resp_alq.status_code == 404:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"Alquiler {alquiler_id} no encontrado.")
        if resp_alq.status_code != 200:
            raise HTTPException(status_code=resp_alq.status_code, detail="Error al consultar alquileres-service.")

        alquiler = resp_alq.json()
        if claims.get("role") == "cliente" and alquiler.get("huesped_id") != claims.get("huesped_id"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Acceso denegado: no puedes consultar alquileres de otro huésped.",
            )

        async def fetch_habitacion():
            try:
                r = await client.get(f"{HABITACIONES_SERVICE_URL}/api/habitaciones/{alquiler['habitacion_id']}")
                if r.status_code == 200:
                    return r.json()
                return {"estado": "No disponible temporalmente"}
            except Exception:
                return {"estado": "No disponible temporalmente"}

        async def fetch_huesped():
            try:
                r = await client.get(f"{HUESPEDES_SERVICE_URL}/api/huespedes/{alquiler['huesped_id']}")
                if r.status_code == 200:
                    return _extraer_datos_huesped(r.json())
                return {"estado": "No disponible temporalmente"}
            except Exception:
                return {"estado": "No disponible temporalmente"}

        hab_detalle, hue_detalle = await asyncio.gather(fetch_habitacion(), fetch_huesped())

    return {
        **alquiler,
        "habitacion_detalle": hab_detalle,
        "huesped_detalle": hue_detalle,
    }


# ==========================================
# Enrutamiento Habitaciones (RBAC)
# ==========================================
@app.get(
    "/api/habitaciones",
    tags=["Enrutamiento Habitaciones"],
    dependencies=[Depends(verify_api_key)],
)
@app.get(
    "/api/habitaciones/{path:path}",
    tags=["Enrutamiento Habitaciones"],
    dependencies=[Depends(verify_api_key)],
)
async def route_habitaciones_get(
    request: Request,
    path: str = "",
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    suffix = f"/{path}" if path else ""
    return await _proxy_request(request, HABITACIONES_SERVICE_URL, f"/api/habitaciones{suffix}", claims=claims)


@app.api_route(
    "/api/habitaciones",
    methods=["POST", "PUT", "PATCH", "DELETE"],
    tags=["Enrutamiento Habitaciones"],
    dependencies=[Depends(verify_api_key)],
)
@app.api_route(
    "/api/habitaciones/{path:path}",
    methods=["POST", "PUT", "PATCH", "DELETE"],
    tags=["Enrutamiento Habitaciones"],
    dependencies=[Depends(verify_api_key)],
)
async def route_habitaciones_write(
    request: Request,
    path: str = "",
    claims: Dict = Depends(require_role("admin", "recepcionista")),
):
    """Crear, editar o eliminar habitaciones está restringido a admin y recepcionista."""
    suffix = f"/{path}" if path else ""
    return await _proxy_request(request, HABITACIONES_SERVICE_URL, f"/api/habitaciones{suffix}", claims=claims)


# ==========================================
# Enrutamiento Huéspedes (RBAC)
# ==========================================
@app.get(
    "/api/huespedes/{huesped_id:int}",
    tags=["Enrutamiento Huéspedes"],
    dependencies=[Depends(verify_api_key)],
)
async def route_huesped_por_id(
    request: Request,
    huesped_id: int,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente" and claims.get("huesped_id") != huesped_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado: como cliente solo puedes consultar tu propio perfil de huésped.",
        )
    return await _proxy_request(request, HUESPEDES_SERVICE_URL, f"/api/huespedes/{huesped_id}", claims=claims)


@app.api_route(
    "/api/huespedes",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    tags=["Enrutamiento Huéspedes"],
    dependencies=[Depends(verify_api_key)],
)
@app.api_route(
    "/api/huespedes/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    tags=["Enrutamiento Huéspedes"],
    dependencies=[Depends(verify_api_key)],
)
async def route_huespedes_admin(
    request: Request,
    path: str = "",
    claims: Dict = Depends(require_role("admin", "recepcionista")),
):
    """El directorio completo de huéspedes y su gestión están restringidos a admin y recepcionista."""
    suffix = f"/{path}" if path else ""
    return await _proxy_request(request, HUESPEDES_SERVICE_URL, f"/api/huespedes{suffix}", claims=claims)


# ==========================================
# Enrutamiento Alquileres y Automatizaciones (RBAC)
# ==========================================
@app.api_route(
    "/api/alquileres/automatizaciones/{path:path}",
    methods=["GET", "POST"],
    tags=["Automatizaciones"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquileres_automatizaciones(
    request: Request,
    path: str,
    claims: Dict = Depends(require_role("admin", "recepcionista")),
):
    return await _proxy_request(
        request,
        ALQUILERES_SERVICE_URL,
        f"/api/alquileres/automatizaciones/{path}",
        claims=claims,
    )


@app.get(
    "/api/alquileres",
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquileres_list(
    request: Request,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente":
        huesped_id_token = claims.get("huesped_id")
        if huesped_id_token is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cliente sin huesped_id asociado.")

        req_hue = request.query_params.get("huesped_id")
        if req_hue is not None and str(req_hue) != str(huesped_id_token):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Acceso denegado: no puedes listar alquileres de otro huésped.",
            )

        override_q = {}
        if request.query_params.get("estado"):
            override_q["estado"] = request.query_params["estado"]

        return await _proxy_request(
            request,
            ALQUILERES_SERVICE_URL,
            f"/api/alquileres/huesped/{huesped_id_token}",
            claims=claims,
            override_query=override_q,
        )

    return await _proxy_request(request, ALQUILERES_SERVICE_URL, "/api/alquileres", claims=claims)


@app.post(
    "/api/alquileres",
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquileres_create(
    request: Request,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente":
        raw_body = await request.body()
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except Exception:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Cuerpo JSON inválido.")

        if payload.get("huesped_id") != claims.get("huesped_id"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Acceso denegado: como cliente solo puedes registrar alquileres para tu propio huesped_id.",
            )

    return await _proxy_request(request, ALQUILERES_SERVICE_URL, "/api/alquileres", claims=claims)


@app.get(
    "/api/alquileres/huesped/{huesped_id:int}",
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquileres_por_huesped(
    request: Request,
    huesped_id: int,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente" and claims.get("huesped_id") != huesped_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Acceso denegado: solo puedes consultar tus propios alquileres.",
        )
    return await _proxy_request(
        request,
        ALQUILERES_SERVICE_URL,
        f"/api/alquileres/huesped/{huesped_id}",
        claims=claims,
    )


@app.get(
    "/api/alquileres/{alquiler_id:int}",
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquiler_por_id(
    request: Request,
    alquiler_id: int,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente":
        await _verificar_propiedad_alquiler(alquiler_id, claims.get("huesped_id"))
    return await _proxy_request(request, ALQUILERES_SERVICE_URL, f"/api/alquileres/{alquiler_id}", claims=claims)


@app.patch(
    "/api/alquileres/{alquiler_id:int}/cancelar",
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquiler_cancelar(
    request: Request,
    alquiler_id: int,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente":
        await _verificar_propiedad_alquiler(alquiler_id, claims.get("huesped_id"))
    return await _proxy_request(
        request,
        ALQUILERES_SERVICE_URL,
        f"/api/alquileres/{alquiler_id}/cancelar",
        claims=claims,
    )


@app.api_route(
    "/api/alquileres/{path:path}",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    tags=["Enrutamiento Alquileres"],
    dependencies=[Depends(verify_api_key)],
)
async def route_alquileres_admin(
    request: Request,
    path: str,
    claims: Dict = Depends(require_role("admin", "recepcionista")),
):
    """Finalización, modificación de contratos y consultas administrativas están restringidas a admin/recepcionista."""
    return await _proxy_request(request, ALQUILERES_SERVICE_URL, f"/api/alquileres/{path}", claims=claims)


# ==========================================
# Enrutamiento Notificaciones / Consumidor Kafka
# ==========================================
@app.get(
    "/api/notificaciones",
    tags=["Notificaciones Kafka"],
    dependencies=[Depends(verify_api_key)],
)
async def route_notificaciones_list(
    request: Request,
    claims: Dict = Depends(require_role("cliente", "recepcionista", "admin")),
):
    if claims.get("role") == "cliente":
        huesped_id_token = claims.get("huesped_id")
        if huesped_id_token is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Cliente sin huesped_id asociado.")
        return await _proxy_request(
            request,
            NOTIFICACIONES_SERVICE_URL,
            f"/api/notificaciones/huesped/{huesped_id_token}",
            claims=claims,
        )
    return await _proxy_request(request, NOTIFICACIONES_SERVICE_URL, "/api/notificaciones", claims=claims)


@app.get(
    "/api/notificaciones/{path:path}",
    tags=["Notificaciones Kafka"],
    dependencies=[Depends(verify_api_key)],
)
async def route_notificaciones_admin(
    request: Request,
    path: str,
    claims: Dict = Depends(require_role("admin", "recepcionista")),
):
    return await _proxy_request(
        request,
        NOTIFICACIONES_SERVICE_URL,
        f"/api/notificaciones/{path}",
        claims=claims,
    )
