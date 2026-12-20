from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import IntegrityError
from slowapi.errors import RateLimitExceeded
from slowapi.middleware import SlowAPIMiddleware
import os

from .rate_limit import limiter

from .routers import auth, catalogos, catalogos_admin, clientes, vehiculos, proveedores, refacciones, herramientas, servicios, dashboard, codigos_postales, fotos, portal_cliente, citas, chatbot, inspecciones, promociones, empleados, configuracion_taller, comisiones, roles, usuarios, cotizaciones, errores as errores_router, superadmin, facturacion, inventario, seguimiento, nota_publica, domicilio, recepcion, notificaciones, paquetes_servicio, nomina, pagos_en_linea, contacto, diagnostico, integracion, agente_wa, consumo as consumo_router, auditoria as auditoria_router, metricas_web, reportes
from . import seed
from . import seed_codigos_postales
from . import seed_marcas_modelos
from . import indices
from . import ws_router
from fastapi.exceptions import RequestValidationError
from .errores import MENSAJE_SOPORTE, registrar_error
from .ws_manager import REDIS_URL, escuchar_bus, manager_global

app = FastAPI(
    # /docs y /redoc solo en desarrollo: en Azure no se publica el mapa de la API
    docs_url=None if os.getenv("WEBSITE_SITE_NAME") else "/docs",
    redoc_url=None if os.getenv("WEBSITE_SITE_NAME") else "/redoc",
    openapi_url=None if os.getenv("WEBSITE_SITE_NAME") else "/openapi.json",
    title="ALDM AutoCore - API",
    description="API de administración para taller mecánico (clientes, vehículos, servicios, refacciones, proveedores, herramientas).",
    version="1.0.0",
)

# Dominios que pueden llamar a esta API — en .env, ALLOWED_ORIGINS separado
# por comas (ej. https://tu-panel.azurestaticapps.net). Por defecto, solo
# los puertos locales de desarrollo del panel web.
_origenes_permitidos = [
    o.strip() for o in (os.getenv("ALLOWED_ORIGINS") or "http://localhost:5173,http://localhost:5174").split(",") if o.strip()
]
# La página informativa (aldmautocore.com, en Cloudflare Pages) manda el
# formulario de contacto a esta API (app.aldmautocore.com).
for _o in ("https://aldmautocore.com", "https://www.aldmautocore.com"):
    if _o not in _origenes_permitidos:
        _origenes_permitidos.append(_o)


# Límite de peticiones por IP (fuerza bruta / saturación) — límite global
# aquí, y uno más estricto directo en /auth/login (ver routers/auth.py).
app.state.limiter = limiter
app.add_exception_handler(
    RateLimitExceeded,
    lambda request, exc: JSONResponse(status_code=429, content={"detail": "Demasiadas peticiones desde esta IP. Espera un momento e intenta de nuevo."}),
)
app.add_middleware(SlowAPIMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1024)  # respuestas JSON ~5x más ligeras

# CORS va al final para quedar como capa más externa: así hasta las respuestas del límite de peticiones (429)
# y de errores llevan sus cabeceras CORS; si no, el navegador las reporta como «Failed to fetch».
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origenes_permitidos,
    allow_credentials=False,  # usamos JWT Bearer, no cookies — no se necesitan credenciales de CORS
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


# Métodos que cambian datos — cuando uno de estos responde 2xx, algo en la
# base de datos cambió y se avisa por el canal global (ver ws_manager.py)
# para que web/mobile/mobile-cliente se refresquen solas, sin tener que
# instrumentar cada endpoint uno por uno.
_METODOS_QUE_CAMBIAN = {"POST", "PUT", "PATCH", "DELETE"}


LIMITE_CUERPO = int(os.getenv("LIMITE_SUBIDA_MB", "25")) * 1024 * 1024


@app.middleware("http")
async def limitar_tamano(request: Request, call_next):
    """Rechaza peticiones más grandes que LIMITE_SUBIDA_MB (25 MB) antes de leerlas."""
    largo = request.headers.get("content-length")
    if largo and largo.isdigit() and int(largo) > LIMITE_CUERPO:
        return JSONResponse(status_code=413, content={"detail": "El archivo es demasiado grande (máximo 25 MB)."})
    return await call_next(request)


@app.middleware("http")
async def medir_salud(request: Request, call_next):
    """Anota estado y tiempo de cada petición de la API (en memoria) para /api/salud."""
    import time
    from . import rendimiento, salud
    t0 = time.time()
    medicion = rendimiento.iniciar()
    try:
        response = await call_next(request)
    except Exception:
        salud.registrar(500, (time.time() - t0) * 1000)
        rendimiento.registrar(request, 500, (time.time() - t0) * 1000, medicion)
        raise
    ms = (time.time() - t0) * 1000
    ruta = request.url.path
    if ruta.startswith("/api/") and ruta not in ("/api/salud", "/api/health"):
        salud.registrar(response.status_code, ms)
    rendimiento.registrar(request, response.status_code, ms, medicion)
    return response


@app.middleware("http")
async def cabeceras_seguridad(request: Request, call_next):
    """Cabeceras básicas de seguridad en todas las respuestas: no se puede
    meter el sistema dentro de otra página (clickjacking), el navegador no
    "adivina" tipos de archivo y en producción solo se usa HTTPS."""
    response = await call_next(request)
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "geolocation=(), microphone=()")
    if os.getenv("WEBSITE_SITE_NAME"):  # Azure (siempre con HTTPS)
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000")
    # CSP solo en /api (respuestas JSON): nunca deben ejecutar ni cargar
    # nada. No se aplica a las rutas que sirven el panel web/sitio porque
    # ese HTML sí necesita sus propios scripts/estilos — ponerle una CSP a
    # ciegas ahí podría romper la página sin poder probarlo primero.
    if request.url.path.startswith("/api/"):
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'",
        )
    else:
        # Panel web / sitio: CSP en modo REPORTE (no bloquea nada, solo el
        # navegador avisa en consola si algún script o conexión no coincide).
        # Cuando esté limpio en producción se cambia a Content-Security-Policy.
        # Defiende de scripts inyectados (p. ej. desde una dependencia o un
        # archivo comprometido) que intenten mandar datos a otro dominio.
        response.headers.setdefault(
            "Content-Security-Policy-Report-Only",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://cdn.jsdelivr.net https://upload.wikimedia.org https://tile.openstreetmap.org https://server.arcgisonline.com; "
            "connect-src 'self' wss: https://en.wikipedia.org; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
        )
        response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    return response


@app.middleware("http")
async def avisar_cambios_globales(request: Request, call_next):
    response = await call_next(request)
    if request.method in _METODOS_QUE_CAMBIAN and 200 <= response.status_code < 300:
        from . import cache_taller
        cache_taller.invalidar(getattr(request.state, "id_taller", None))  # el panel vuelve a calcular sus totales
    try:
        if (
            request.method in _METODOS_QUE_CAMBIAN
            and 200 <= response.status_code < 300
            and (manager_global.conexiones or REDIS_URL)
        ):
            partes = [p for p in request.url.path.split("/") if p]
            # primer segmento útil del path como "tabla" (saltando el
            # prefijo /api que usan algunos routers)
            tabla = partes[1] if partes and partes[0] == "api" and len(partes) > 1 else (partes[0] if partes else "")
            if tabla and tabla not in ("ws", "notificaciones", "uploads", "superadmin"):
                await manager_global.difundir(
                    {"tipo": "cambio", "tabla": tabla, "metodo": request.method},
                    getattr(request.state, "id_taller", None),
                )
    except Exception:
        # el aviso de refresco nunca debe tronar la respuesta real
        pass
    return response


@app.exception_handler(IntegrityError)
def integrity_error_handler(request: Request, exc: IntegrityError):
    """Violaciones de la base (llaves foráneas, duplicados, campos vacíos):
    mensaje claro para el usuario y el detalle técnico en la bitácora."""
    detalle = str(getattr(exc, "orig", exc)).lower()
    if "unique" in detalle or "duplicate" in detalle:
        mensaje = "Ya existe un registro con ese mismo valor único (por ejemplo, VIN o nombre de usuario)."
    elif "foreign key" in detalle or "violates foreign key" in detalle:
        mensaje = "No se puede completar la acción porque hay registros relacionados que dependen de este."
    elif "not null" in detalle:
        mensaje = "Falta un campo obligatorio para poder guardar este registro."
    else:
        codigo = registrar_error(request, exc, 400)
        return JSONResponse(status_code=400, content={"detail": MENSAJE_SOPORTE.format(codigo=codigo), "codigo": codigo})
    codigo = registrar_error(request, exc, 400, mensaje=mensaje)
    return JSONResponse(status_code=400, content={"detail": f"{mensaje} (código {codigo})", "codigo": codigo})


@app.exception_handler(RequestValidationError)
async def validacion_handler(request: Request, exc: RequestValidationError):
    """Datos que la app mandó mal: se guarda el detalle y el usuario ve el código."""
    # Solo ubicación y tipo de cada error: el valor enviado ("input") puede traer contraseñas
    errores = [{"loc": e.get("loc"), "msg": e.get("msg"), "type": e.get("type")} for e in exc.errors()]
    codigo = registrar_error(request, None, 422, mensaje="Validación: " + str(errores)[:400], detalle=str(errores)[:4000])
    return JSONResponse(status_code=422, content={"detail": MENSAJE_SOPORTE.format(codigo=codigo), "codigo": codigo})


@app.exception_handler(Exception)
async def error_inesperado_handler(request: Request, exc: Exception):
    """Cualquier error no previsto (500): código de soporte + bitácora del taller."""
    codigo = registrar_error(request, exc, 500)
    return JSONResponse(status_code=500, content={"detail": MENSAJE_SOPORTE.format(codigo=codigo), "codigo": codigo})


def _esperar_base_de_datos(intentos: int = 8, espera: int = 15):
    """La base puede tardar en aceptar conexiones al arrancar (reinicio o mantenimiento
    de Azure SQL): reintenta en lugar de tumbar el arranque de la app."""
    import time
    from sqlalchemy import text
    from sqlalchemy.exc import OperationalError, DBAPIError
    from .database import engine

    for intento in range(1, intentos + 1):
        try:
            with engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return
        except (OperationalError, DBAPIError) as error:
            if intento == intentos:
                raise
            print(f"[arranque] base de datos no disponible, reintento {intento}/{intentos - 1} en {espera}s: {error.__class__.__name__}")
            time.sleep(espera)


@app.on_event("startup")
async def iniciar_bus_ws():
    if REDIS_URL:
        import asyncio

        asyncio.create_task(escuchar_bus())


@app.on_event("startup")
async def iniciar_conexiones_calientes():
    """Mantiene vivas las conexiones a la base (ver rendimiento.mantener_conexiones)."""
    import asyncio
    from . import rendimiento
    from .database import engine
    asyncio.create_task(rendimiento.mantener_conexiones(engine))


@app.on_event("startup")
async def iniciar_vigilante_salud():
    """Vigilante interno: avisa (WhatsApp, correo y push al súper admin) si la API se degrada."""
    if os.getenv("SALUD_KEY") or os.getenv("ALERTA_WHATSAPP") or os.getenv("ALERTA_EMAIL"):
        import asyncio
        from . import salud
        asyncio.create_task(salud.vigilar())


def _depurar_errores_viejos():
    """La base Basic tiene 2 GB: borra los errores técnicos con más de ERRORES_DIAS días (90) y las
    peticiones lentas con más de RENDIMIENTO_DIAS (30). No toca la bitácora de auditoría."""
    from datetime import datetime, timedelta
    from sqlalchemy import text
    from .database import engine
    for tabla, variable, omision in (("errores_sistema", "ERRORES_DIAS", "90"), ("peticiones_lentas", "RENDIMIENTO_DIAS", "30")):
        try:
            dias = max(7, int(os.getenv(variable, omision)))
            with engine.begin() as conn:
                r = conn.execute(text(f"DELETE FROM {tabla} WHERE fecha < :limite"), {"limite": datetime.utcnow() - timedelta(days=dias)})
            if r.rowcount:
                print(f"[arranque] {tabla}: {r.rowcount} registros de más de {dias} días borrados")
        except Exception as e:  # noqa: BLE001
            print(f"[arranque] no se pudo depurar {tabla}: {e.__class__.__name__}")


@app.on_event("startup")
def on_startup():
    _esperar_base_de_datos()
    seed.run()
    _depurar_errores_viejos()
    seed_codigos_postales.run()
    seed_marcas_modelos.run()
    indices.asegurar()
    indices.migrar_estatus_empleados()


try:
    from .database import engine as _engine
    from .telemetria import activar as _activar_telemetria

    _activar_telemetria(app, _engine)
except Exception:  # noqa: BLE001 — opcional
    pass
app.include_router(auth.router)
app.include_router(agente_wa.router)
app.include_router(metricas_web.router, prefix="/api")
app.include_router(dashboard.router)
app.include_router(clientes.router)
app.include_router(vehiculos.router)
app.include_router(proveedores.router)
app.include_router(refacciones.router)
app.include_router(herramientas.router)
app.include_router(servicios.router)
app.include_router(catalogos.router)
app.include_router(catalogos_admin.router)
app.include_router(codigos_postales.router)
app.include_router(fotos.router)
app.include_router(portal_cliente.router)
app.include_router(citas.router)
app.include_router(chatbot.router)
app.include_router(inspecciones.router)
app.include_router(promociones.router)
app.include_router(empleados.router)
app.include_router(configuracion_taller.router)
app.include_router(comisiones.router)
app.include_router(roles.router)
app.include_router(usuarios.router)
app.include_router(cotizaciones.router)
app.include_router(errores_router.router)
app.include_router(superadmin.router)
app.include_router(facturacion.router)
app.include_router(notificaciones.router)
app.include_router(nomina.router)
app.include_router(pagos_en_linea.router)
app.include_router(contacto.router)
app.include_router(integracion.router)
app.include_router(diagnostico.router)
app.include_router(consumo_router.router)
app.include_router(auditoria_router.router)
app.include_router(inventario.router)
app.include_router(seguimiento.publico)
app.include_router(nota_publica.publico)
app.include_router(seguimiento.interno)
app.include_router(domicilio.publico)
app.include_router(domicilio.interno)
app.include_router(paquetes_servicio.router)
app.include_router(recepcion.router)
app.include_router(reportes.router)
app.include_router(ws_router.router)

# Archivos subidos (fotos de vehículos/servicios) — se sirven directo desde
# disco, sin depender de ningún servicio externo de almacenamiento.
# En Azure se apunta a /home/uploads (almacenamiento persistente): la carpeta
# del código se reemplaza en cada despliegue y se perderían las fotos.
from . import almacenamiento
from .almacenamiento import UPLOADS_DIR


class UploadsSinSniffing(StaticFiles):
    """Le agrega X-Content-Type-Options: nosniff a cada archivo servido de
    /uploads — así el navegador nunca intenta "adivinar" el contenido y
    ejecutarlo como HTML/script, use el Content-Type que use."""

    async def get_response(self, path, scope):
        if path.replace("\\", "/").lstrip("/").startswith("facturas/"):
            raise HTTPException(status_code=404)
        respuesta = await super().get_response(path, scope)
        respuesta.headers["X-Content-Type-Options"] = "nosniff"
        return respuesta


if almacenamiento.USA_BLOB:
    import mimetypes

    from fastapi import Response

    @app.get("/uploads/{ruta:path}", include_in_schema=False)
    def servir_upload(ruta: str):
        if ruta.lstrip("/").startswith("facturas/"):
            raise HTTPException(status_code=404, detail="Archivo no encontrado")
        datos = almacenamiento.leer(ruta)
        if datos is None:
            raise HTTPException(status_code=404, detail="Archivo no encontrado")
        return Response(
            content=datos,
            media_type=mimetypes.guess_type(ruta)[0] or "application/octet-stream",
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400"},
        )
else:
    app.mount("/uploads", UploadsSinSniffing(directory=UPLOADS_DIR), name="uploads")

# Página informativa (carpeta sitio-web del repo; el despliegue la copia a app/sitio).
# Se entrega en /sitio y su formulario manda las solicitudes a /api/contacto.
_repo_sitio = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "sitio-web")
SITIO_DIR = next((d for d in (os.getenv("SITIO_DIR"), os.path.join(os.path.dirname(__file__), "sitio"), _repo_sitio) if d and os.path.isdir(d)), None)
if SITIO_DIR:
    app.mount("/sitio", StaticFiles(directory=SITIO_DIR, html=True), name="sitio")


@app.get("/api/salud")
def salud_detallada(request: Request, bd: int = 1):
    """Estado detallado para el panel de control y el vigilante externo. Requiere la
    cabecera X-Salud-Key (variable SALUD_KEY); sin clave configurada el endpoint no existe.
    ?bd=0 no toca la base."""
    from . import salud
    if not salud.clave_valida(request.headers.get("x-salud-key")):
        raise HTTPException(status_code=404, detail="No encontrado")
    return salud.estado(revisar_bd=bool(bd))


@app.get("/api/health")
def health():
    """También la usa el workflow mantener-bd-activa.yml: al tocar la base
    confirma que la base responde."""
    from sqlalchemy import text
    from .database import engine
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        bd = "ok"
    except Exception:
        bd = "error"
    return {"status": "ok", "bd": bd}


# Página web (web-admin compilada con `npm run build`). En producción el mismo
# servidor entrega la web y la API, así /api, /uploads y los WebSockets quedan
# en el mismo dominio. Si la carpeta no existe (desarrollo local con Vite),
# "/" solo responde el estado de la API.
WEB_DIR = os.getenv("WEB_DIR") or os.path.join(os.path.dirname(__file__), "web")
_WEB_INDEX = os.path.join(WEB_DIR, "index.html")

if os.path.isfile(_WEB_INDEX):
    from fastapi.responses import FileResponse

    _WEB_RAIZ = os.path.realpath(WEB_DIR)

    @app.get("/{ruta:path}", include_in_schema=False)
    def pagina_web(ruta: str):
        if ruta.startswith(("api/", "uploads/")):
            raise HTTPException(status_code=404)
        archivo = os.path.realpath(os.path.join(_WEB_RAIZ, ruta))
        # Nunca salir de la carpeta web (evita ../../ en la URL)
        if ruta and archivo.startswith(_WEB_RAIZ + os.sep) and os.path.isfile(archivo):
            # Los archivos de /assets llevan hash en el nombre (cambian si cambia el contenido): el navegador los guarda un año.
            # Fuentes e imágenes propias: una semana. Lo demás se revalida siempre.
            if ruta.startswith("assets/"):
                cache = "public, max-age=31536000, immutable"
            elif ruta.startswith("fuentes/") or ruta.endswith((".webp", ".png", ".ico", ".svg", ".woff2")):
                cache = "public, max-age=604800"
            else:
                cache = "no-cache"
            return FileResponse(archivo, headers={"Cache-Control": cache})
        # Rutas de React Router (/clientes, /servicios/5...) -> index.html
        return FileResponse(_WEB_INDEX, headers={"Cache-Control": "no-cache"})
else:
    @app.get("/")
    def root():
        return {"status": "ok", "servicio": "ALDM AutoCore API"}
