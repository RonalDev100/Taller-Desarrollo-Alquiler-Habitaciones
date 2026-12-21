# Sistema de Hotelería Unificada — Arquitectura de Microservicios

Sistema integral para la gestión hotelera (habitaciones, huéspedes y contratos de alquiler) implementado bajo arquitectura de microservicios con persistencia políglota y contenedorizado con Docker Compose.

---

## 📁 Estructura del Proyecto

```text
Hoteleria unificado/
├── docker-compose.yml        # Orquestación de contenedores, Kafka y redes
├── api-gateway/              # API Gateway unificado (FastAPI :8000, X-API-KEY + JWT + RBAC)
├── huespedes-service/        # Microservicio de Huéspedes (Spring Boot 3.3 + SQL Server)
├── habitaciones-service/     # Microservicio de Habitaciones (FastAPI + MySQL 8.0)
├── alquileres-service/       # Microservicio Orquestador de Alquileres (FastAPI + MongoDB + Kafka + Scheduler)
├── notificaciones-service/   # Consumidor Kafka de Notificaciones y Auditoría (FastAPI + MongoDB :8002)
└── frontend/                 # Aplicación Web SPA por roles (HTML5 / CSS3 / JS + Nginx Proxy)
```

---

## 🛠️ Tecnologías y Puertos

| Módulo | Directorio | Lenguaje / Framework | Base de Datos / Broker | Puerto Local |
|---|---|---|---|---|
| **API Gateway** | `api-gateway/` | Python 3.12 (FastAPI) | — | `:8000` |
| **Huéspedes** | `huespedes-service/` | Java 21 (Spring Boot 3.3) | SQL Server 2022 | `:8082` |
| **Habitaciones** | `habitaciones-service/` | Python 3.12 (FastAPI) | MySQL 8.0 | `:8001` |
| **Alquileres** | `alquileres-service/` | Python 3.12 (FastAPI) | MongoDB 7.0 + Kafka + Scheduler | `:3003` |
| **Notificaciones** | `notificaciones-service/` | Python 3.12 (FastAPI) | Consumidor Kafka + MongoDB | `:8002` |
| **Kafka** | `docker-compose.yml` | Apache Kafka 3.8 (KRaft) | Topic `hotel-alquileres-eventos` (`retention.ms=60000`) | `:9092` |
| **Frontend** | `frontend/` | JavaScript nativo + Nginx | — | `:5000` |

---

## 🚀 Despliegue con Docker Compose

Para compilar y levantar todos los microservicios, el API Gateway, Kafka y bases de datos simultáneamente:

```bash
docker compose up --build -d
```

Una vez levantados los contenedores, accede a la aplicación en:
* **Frontend Web:** [http://localhost:5000](http://localhost:5000)
* **API Gateway (Swagger):** [http://localhost:8000/docs](http://localhost:8000/docs)
* **API Habitaciones (Swagger):** [http://localhost:8001/docs](http://localhost:8001/docs)
* **API Huéspedes:** [http://localhost:8082/api/huespedes](http://localhost:8082/api/huespedes)
* **API Alquileres (Swagger):** [http://localhost:3003/docs](http://localhost:3003/docs)

---

## 🔐 Pruebas del API Gateway (`X-API-KEY` y Degradación Elegante)

Todas las rutas `/api/*` del Gateway (`:8000`) exigen la cabecera `X-API-KEY: clave2026`:

```powershell
# 1. Sin API Key (debe responder 403 Forbidden)
curl.exe -i http://localhost:8000/api/habitaciones

# 2. Con API Key válida (enruta a habitaciones-service :8001)
curl.exe -i -H "X-API-KEY: clave2026" http://localhost:8000/api/habitaciones

# 3. Endpoint agregado con degradación elegante
curl.exe -i -H "X-API-KEY: clave2026" http://localhost:8000/api/alquileres-detalle/1
```

---

## 🛡️ Pruebas del JWT Authorizer (Roles, Integridad y Blacklist)

El API Gateway (`:8000`) incluye autenticación con usuario/contraseña, emisión HS256, control de roles (RBAC) en todas las rutas y lista negra en memoria (`jti`):

```powershell
# 1. Emitir token como 'cliente' (usuario: carlos / clave: cliente123)
curl.exe -X POST "http://localhost:8000/auth/login" -H "Content-Type: application/json" -d "{\"username\":\"carlos\",\"password\":\"cliente123\"}"

# 2. Acceso normal al perfil (200 OK)
curl.exe -i -H "Authorization: Bearer <TU_TOKEN>" http://localhost:8000/api/perfil

# 3. Prueba de escalado de privilegios con rol 'cliente' (403 Forbidden)
curl.exe -i -X DELETE -H "Authorization: Bearer <TU_TOKEN>" http://localhost:8000/api/admin/borrar-sistema
curl.exe -i -X POST -H "X-API-KEY: clave2026" -H "Authorization: Bearer <TU_TOKEN>" -H "Content-Type: application/json" -d "{\"numero\":\"999\",\"piso\":9,\"precio\":100}" http://localhost:8000/api/habitaciones

# 4. Cerrar sesión (agrega el jti a la Blacklist en memoria; un nuevo intento devolverá 401 Unauthorized)
curl.exe -i -X POST -H "Authorization: Bearer <TU_TOKEN>" http://localhost:8000/auth/logout
```

---

## 📨 Verificación de Retención en Kafka (`retention.ms=60000`)

El topic `hotel-alquileres-eventos` se crea automáticamente con `retention.ms=60000` (1 minuto) y `segment.ms=15000`:

```powershell
# 1. Verificar configuración del topic
docker exec hotel-kafka /opt/kafka/bin/kafka-topics.sh --bootstrap-server localhost:29092 --describe --topic hotel-alquileres-eventos

# 2. Enviar un mensaje de prueba
"mensaje de prueba retencion 1 min" | docker exec -i hotel-kafka /opt/kafka/bin/kafka-console-producer.sh --bootstrap-server localhost:29092 --topic hotel-alquileres-eventos

# 3. Leer mensajes disponibles inmediatamente
docker exec hotel-kafka /opt/kafka/bin/kafka-console-consumer.sh --bootstrap-server localhost:29092 --topic hotel-alquileres-eventos --from-beginning --timeout-ms 5000

# 4. Esperar ~75 segundos y volver a ejecutar el paso 3 para comprobar que el mensaje fue borrado por retención.
```

