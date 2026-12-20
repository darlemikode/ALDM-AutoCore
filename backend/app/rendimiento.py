"""Registro de peticiones lentas (panel Súper admin → Rendimiento).

Cada petición de la API lleva un contador de consultas SQL y del tiempo en la base. Si tarda
más de LENTA_MS (1000 ms por omisión) se guarda en `peticiones_lentas` en segundo plano, sin
retrasar la respuesta. La ruta se normaliza (/api/servicios/40 → /api/servicios/{id}) para poder
agrupar.
"""
import asyncio
import contextvars
import os
import re
import time
from datetime import datetime

from sqlalchemy import event

LENTA_MS = int(os.getenv("LENTA_MS", "1000"))
_EXCLUIR = ("/api/salud", "/api/health", "/api/superadmin/rendimiento")
_medicion: contextvars.ContextVar[dict | None] = contextvars.ContextVar("medicion_peticion", default=None)


def normalizar(ruta: str) -> str:
    ruta = re.sub(r"/\d+(?=/|$)", "/{id}", ruta)
    # Token: 20+ caracteres con al menos un dígito (así "refacciones-bajo-stock-top" no se confunde)
    return re.sub(r"/(?=[A-Za-z_\-]*\d)[A-Za-z0-9_\-]{20,}(?=/|$)", "/{token}", ruta)[:200]


def iniciar() -> dict:
    m = {"consultas": 0, "ms_bd": 0.0, "conexiones": 0, "ms_conexion": 0.0}
    _medicion.set(m)
    return m


def instalar(engine) -> None:
    """Cuenta consultas y tiempo en la base de la petición en curso."""
    @event.listens_for(engine, "before_cursor_execute")
    def _antes(conn, cursor, statement, params, context, executemany):
        conn.info["_t_consulta"] = time.perf_counter()

    # Conexiones nuevas a la base (abrir una contra Azure SQL es caro): cuántas y cuánto tardaron
    @event.listens_for(engine, "do_connect")
    def _antes_de_conectar(dialect, conn_rec, cargs, cparams):
        conn_rec.info["_t_conexion"] = time.perf_counter()

    @event.listens_for(engine, "connect")
    def _conectado(dbapi_conn, conn_rec):
        m = _medicion.get()
        if m is not None:
            m["conexiones"] += 1
            m["ms_conexion"] += (time.perf_counter() - conn_rec.info.pop("_t_conexion", time.perf_counter())) * 1000

    @event.listens_for(engine, "after_cursor_execute")
    def _despues(conn, cursor, statement, params, context, executemany):
        m = _medicion.get()
        if m is not None:
            m["consultas"] += 1
            m["ms_bd"] += (time.perf_counter() - conn.info.pop("_t_consulta", time.perf_counter())) * 1000


def _guardar(datos: dict) -> None:
    from . import models
    from .database import sesion_global
    db = sesion_global()
    try:
        db.add(models.PeticionLenta(**datos))
        db.commit()
    except Exception:  # noqa: BLE001 — el registro nunca debe afectar al sistema
        db.rollback()
    finally:
        db.close()


def registrar(request, status: int, ms: float, medicion: dict) -> None:
    ruta = request.url.path
    if ms < LENTA_MS or not ruta.startswith("/api/") or ruta.startswith(_EXCLUIR):
        return
    datos = {
        "fecha": datetime.utcnow(), "metodo": request.method, "ruta": normalizar(ruta), "ruta_real": ruta[:255],
        "status": status, "ms": int(ms), "consultas": medicion["consultas"], "ms_bd": int(medicion["ms_bd"]),
        "conexiones": medicion["conexiones"], "ms_conexion": int(medicion["ms_conexion"]),
        "id_taller": getattr(request.state, "id_taller", None),
    }
    asyncio.get_event_loop().run_in_executor(None, _guardar, datos)


# --- Conexiones siempre calientes ---------------------------------------------
# Azure corta las conexiones TCP que pasan ~4 min sin uso; con poco tráfico (1 taller) casi cada
# clic encontraba la conexión muerta y tenía que abrir otra (0.5–2.5 s cada una), y las demás
# peticiones del mismo clic esperaban en fila. Cada KEEPALIVE_SEG se toman todas las conexiones
# que están en reposo y se les hace un SELECT 1 (costo casi nulo para la base).
KEEPALIVE_SEG = int(os.getenv("DB_KEEPALIVE_SEG", "120"))


def _calentar(engine) -> int:
    from sqlalchemy import text
    pool = engine.pool
    cuantas = max(1, min(pool.checkedin(), pool.size()))
    conexiones = []
    try:
        for _ in range(cuantas):
            c = engine.connect()
            conexiones.append(c)
            c.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 — si la base no responde, la siguiente vuelta lo reintenta
        pass
    finally:
        for c in conexiones:
            c.close()
    return len(conexiones)


async def mantener_conexiones(engine) -> None:
    if engine.dialect.name == "sqlite" or KEEPALIVE_SEG <= 0:
        return
    loop = asyncio.get_event_loop()
    while True:
        await asyncio.sleep(KEEPALIVE_SEG)
        try:
            await loop.run_in_executor(None, _calentar, engine)
        except Exception:  # noqa: BLE001
            pass
