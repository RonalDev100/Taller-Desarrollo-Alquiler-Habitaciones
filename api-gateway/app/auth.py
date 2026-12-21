import hashlib
import hmac
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

import jwt
from fastapi import Depends, HTTPException, Security, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

JWT_SECRET_KEY = os.getenv("JWT_SECRET_KEY", "aura-hotel-super-secret-2026")
JWT_ALGORITHM = "HS256"
JWT_EXPIRATION_MINUTES = int(os.getenv("JWT_EXPIRATION_MINUTES", "60"))
PASSWORD_SALT = os.getenv("PASSWORD_SALT", "aura-hotel-salt-2026")

# Lista negra (Blacklist) en memoria con los jti revocados mediante /auth/logout
TOKEN_BLACKLIST: set[str] = set()

bearer_scheme = HTTPBearer(auto_error=False)


def _hash_password(password: str) -> str:
    """Genera hash PBKDF2-HMAC-SHA256 para credenciales de usuario."""
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        PASSWORD_SALT.encode("utf-8"),
        100_000,
    )
    return dk.hex()


# Directorio de usuarios con rol fijo y contraseña hasheada (evita escalado de privilegios en /auth/login)
USERS_DB: Dict[str, Dict[str, Any]] = {
    "admin": {
        "username": "admin",
        "password_hash": _hash_password("admin123"),
        "role": "admin",
        "huesped_id": None,
        "nombre": "Administrador del Hotel",
    },
    "recepcion": {
        "username": "recepcion",
        "password_hash": _hash_password("recepcion123"),
        "role": "recepcionista",
        "huesped_id": None,
        "nombre": "Recepción Aura Hotel",
    },
    "carlos": {
        "username": "carlos",
        "password_hash": _hash_password("cliente123"),
        "role": "cliente",
        "huesped_id": 1,
        "nombre": "Carlos Mendoza (Huésped #1)",
    },
    "ana": {
        "username": "ana",
        "password_hash": _hash_password("cliente123"),
        "role": "cliente",
        "huesped_id": 2,
        "nombre": "Ana Torres (Huésped #2)",
    },
}


def authenticate_user(username: str, password: str) -> Dict[str, Any]:
    """Valida credenciales de usuario y retorna sus atributos de identidad y rol."""
    user = USERS_DB.get(username.strip().lower())
    if not user or not hmac.compare_digest(user["password_hash"], _hash_password(password)):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Usuario o contraseña incorrectos.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


def create_access_token(
    username: str,
    role: str,
    huesped_id: Optional[int] = None,
    nombre: Optional[str] = None,
) -> Dict[str, Any]:
    """Emite un JWT firmado con HS256 incluyendo sub, role, huesped_id, jti y exp."""
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=JWT_EXPIRATION_MINUTES)
    jti = str(uuid.uuid4())
    role_norm = role.strip().lower()

    payload: Dict[str, Any] = {
        "sub": username.strip(),
        "username": username.strip(),
        "role": role_norm,
        "huesped_id": huesped_id,
        "nombre": nombre or username.strip(),
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
    }
    token = jwt.encode(payload, JWT_SECRET_KEY, algorithm=JWT_ALGORITHM)
    return {
        "access_token": token,
        "token_type": "bearer",
        "username": payload["username"],
        "role": role_norm,
        "huesped_id": huesped_id,
        "nombre": payload["nombre"],
        "jti": jti,
        "expires_in_minutes": JWT_EXPIRATION_MINUTES,
    }


def decode_and_validate_token(token: str) -> Dict[str, Any]:
    """Valida firma, expiración y blacklist en memoria del JWT."""
    try:
        claims = jwt.decode(token, JWT_SECRET_KEY, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token expirado.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token inválido o manipulado.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    jti = claims.get("jti")
    if not jti or jti in TOKEN_BLACKLIST:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token revocado (sesión cerrada en blacklist).",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return claims


def verify_jwt_token(
    credentials: Optional[HTTPAuthorizationCredentials] = Security(bearer_scheme),
) -> Dict[str, Any]:
    """Dependencia obligatoria del JWT Authorizer."""
    if not credentials or credentials.scheme.lower() != "bearer" or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token Bearer faltante.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return decode_and_validate_token(credentials.credentials)


def verify_optional_jwt_token(
    credentials: Optional[HTTPAuthorizationCredentials] = Security(bearer_scheme),
) -> Optional[Dict[str, Any]]:
    """Si el cliente envía Bearer token en rutas con X-API-KEY, valida firma y blacklist."""
    if not credentials or not credentials.credentials:
        return None
    if credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Esquema de autorización inválido. Use Bearer.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return decode_and_validate_token(credentials.credentials)


def require_role(*allowed_roles: str):
    """Control de acceso basado en roles (RBAC): responde 403 Forbidden si el rol no coincide."""
    normalized_allowed = {r.strip().lower() for r in allowed_roles}

    def _role_checker(claims: Dict[str, Any] = Depends(verify_jwt_token)) -> Dict[str, Any]:
        user_role = str(claims.get("role") or "").lower()
        if user_role not in normalized_allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Acceso denegado: el rol '{user_role}' no tiene permisos para esta operación.",
            )
        return claims

    return _role_checker


def revoke_token(claims: Dict[str, Any]) -> str:
    """Agrega el jti del token a la lista negra en memoria."""
    jti = str(claims.get("jti") or "")
    if jti:
        TOKEN_BLACKLIST.add(jti)
    return jti
