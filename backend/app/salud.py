"""Salud del sistema: métricas de la API en memoria, estado detallado
(/api/salud) y alertas cuando algo se degrada o se cae.

Variables (todas opcionales):
  SALUD_KEY            clave para consultar /api/salud (sin ella el endpoint no existe)
  ALERTA_WHATSAPP      teléfonos (10 dígitos, separados por coma) que reciben la alerta por WhatsApp
                       (usa WHATSAPP_TOKEN y WHATSAPP_PHONE_ID; sin plantilla Meta solo entrega texto si ese
                       número escribió al de ALDM en las últimas 24 h)
  ALERTA_WHATSAPP_PLANTILLA  (opcional) plantilla aprobada con 2 parámetros: título y mensaje
  ALERTA_EMAIL         correo que recibe la alerta (por omisión SOPORTE_EMAIL); requiere SMTP_* configurado
  Además siempre se manda push a los súper administradores con la app instalada.
  SALUD_VIGILAR_BD=1   el vigilante interno también prueba la base (Azure SQL Basic no se pausa
                       ni cobra extra por esto; consume un poco de los 5 DTU)
  SALUD_CADA_SEG       cada cuánto evalúa el vigilante interno (por omisión 120)
"""
import asyncio
import hmac
import os
import time
from collections import deque


INICIO = time.time()
_VENTANA_SEG = 900  # se conservan 15 min
_muestras: deque = deque(maxlen=20000)  # (momento, status, milisegundos)
_ultimo_nivel = "ok"
_pendiente = {"nivel": None, "veces": 0}


def registrar(status: int, ms: float) -> None:
    _muestras.append((time.time(), int(status), float(ms)))


def _recientes(segundos: int):
    corte = time.time() - segundos
    return [m for m in _muestras if m[0] >= corte]


def resumen_api() -> dict:
    filas = _recientes(300)
    n = len(filas)
    errores = sum(1 for _, s, _ in filas if s >= 500)
    tiempos = sorted(ms for _, _, ms in filas)
    p95 = int(tiempos[min(len(tiempos) - 1, int(len(tiempos) * 0.95))]) if tiempos else 0
    return {"req_5m": n, "err5xx_5m": errores, "p95_ms": p95, "uptime_s": int(time.time() - INICIO)}


def clave_valida(recibida: str | None) -> bool:
    esperada = (os.getenv("SALUD_KEY") or "").strip()
    return bool(esperada and recibida and hmac.compare_digest(esperada, recibida.strip()))


def probar_bd() -> dict:
    from sqlalchemy import text
    from .database import engine
    t0 = time.time()
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return {"ok": True, "ms": int((time.time() - t0) * 1000)}
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "ms": int((time.time() - t0) * 1000), "error": e.__class__.__name__}


def errores_recientes(minutos: int = 15) -> int | None:
    try:
        from datetime import datetime, timedelta
        from . import models
        from .database import sesion_global
        db = sesion_global()
        try:
            desde = datetime.utcnow() - timedelta(minutes=minutos)
            return db.query(models.ErrorSistema).execution_options(sin_filtro_taller=True).filter(models.ErrorSistema.fecha >= desde).count()
        finally:
            db.close()
    except Exception:  # noqa: BLE001
        return None


def nivel_de(api: dict, bd: dict | None) -> str:
    if bd is not None and not bd["ok"]:
        return "caido"
    # Con poco tráfico una sola petición lenta (un PDF, una foto) dispararía la alerta: se exigen 20 en 5 min
    suficiente = api["req_5m"] >= 20
    tasa = api["err5xx_5m"] / api["req_5m"] if suficiente else 0
    lento = suficiente and api["p95_ms"] > 2500
    if tasa > 0.05 or lento or (bd is not None and bd["ms"] > 1500):
        return "degradado"
    return "ok"


def estado(revisar_bd: bool = True) -> dict:
    from .ws_manager import manager_global
    api = resumen_api()
    bd = probar_bd() if revisar_bd else None
    salida = {
        "estado": nivel_de(api, bd),
        "version": os.getenv("APP_VERSION") or os.getenv("WEBSITE_SITE_NAME") or "local",
        "api": api,
        "bd": bd,
        "ws": len(manager_global.conexiones),
    }
    if bd is not None and bd["ok"]:
        salida["errores_15m"] = errores_recientes(15)
    return salida


def _telefonos() -> list[str]:
    return [t.strip() for t in (os.getenv("ALERTA_WHATSAPP") or "").split(",") if len("".join(c for c in t if c.isdigit())) >= 10]


def _correo_alerta() -> str:
    return (os.getenv("ALERTA_EMAIL") or os.getenv("SOPORTE_EMAIL") or "soporte@aldmautocore.com").strip()


def _ocultar_correo(c: str) -> str:
    if "@" not in c:
        return ""
    u, d = c.split("@", 1)
    return f"{u[:2]}***@{d}"


def _tokens_superadmin() -> list[str]:
    from . import models
    from .database import sesion_global
    db = sesion_global()
    try:
        return [u.push_token for u in db.query(models.Usuario).filter(
            models.Usuario.es_superadmin == True, models.Usuario.activo == True, models.Usuario.push_token.isnot(None)).all()]  # noqa: E712
    finally:
        db.close()


def canales() -> dict:
    """Qué canales de alerta están listos (sin exponer secretos ni números completos)."""
    from . import whatsapp_envio
    from .notifications import _smtp_configurado
    try:
        push = len(_tokens_superadmin())
    except Exception:  # noqa: BLE001
        push = 0
    tels = _telefonos()
    return {
        "whatsapp": {"configurado": whatsapp_envio.configurado() and bool(tels),
                     "credenciales": whatsapp_envio.configurado(),
                     "destinos": ["…" + "".join(c for c in t if c.isdigit())[-4:] for t in tels],
                     "plantilla": bool((os.getenv("ALERTA_WHATSAPP_PLANTILLA") or "").strip())},
        "correo": {"configurado": _smtp_configurado(), "destino": _ocultar_correo(_correo_alerta())},
        "push": {"configurado": push > 0, "dispositivos": push},
        "vigilante": bool(os.getenv("SALUD_KEY") or _telefonos() or os.getenv("ALERTA_EMAIL")),
    }


def _enviar_whatsapp_y_correo(nivel: str, titulo: str, mensaje: str) -> dict:
    from . import whatsapp_envio
    from .notifications import _enviar_correo, _smtp_configurado
    plantilla = (os.getenv("ALERTA_WHATSAPP_PLANTILLA") or "").strip() or None
    texto = f"*{titulo}*\n{mensaje}"
    wa = []
    for t in _telefonos():
        ok, motivo = whatsapp_envio.enviar_con_detalle(t, texto, plantilla=plantilla, parametros=(titulo, mensaje) if plantilla else ())
        wa.append({"destino": "…" + "".join(c for c in t if c.isdigit())[-4:], "ok": ok, "error": motivo})
    correo = None
    if _smtp_configurado():
        try:
            _enviar_correo(_correo_alerta(), f"[ALDM {nivel.upper()}] {titulo}", mensaje)
            correo = True
        except Exception:  # noqa: BLE001
            correo = False
    return {"whatsapp": wa, "correo": correo}


async def avisar(nivel: str, titulo: str, mensaje: str) -> dict:
    """Manda la alerta por WhatsApp, correo y push. Nunca lanza excepciones; regresa el resultado por canal."""
    try:
        r = await asyncio.get_event_loop().run_in_executor(None, _enviar_whatsapp_y_correo, nivel, titulo, mensaje)
    except Exception:  # noqa: BLE001
        r = {"whatsapp": [], "correo": False}
    enviados = 0
    try:
        from .push_notifications import enviar_push
        for t in await asyncio.get_event_loop().run_in_executor(None, _tokens_superadmin):
            await enviar_push(t, titulo, mensaje, {"tipo": "salud", "nivel": nivel})
            enviados += 1
    except Exception:  # noqa: BLE001
        pass
    r["push"] = enviados
    return r


_avisar = avisar  # nombre anterior


async def vigilar() -> None:
    """Evalúa cada SALUD_CADA_SEG; avisa al cambiar de estado (confirmado 2 veces seguidas)."""
    global _ultimo_nivel
    cada = max(30, int(os.getenv("SALUD_CADA_SEG", "120")))
    con_bd = os.getenv("SALUD_VIGILAR_BD") == "1"
    while True:
        await asyncio.sleep(cada)
        try:
            e = await asyncio.get_event_loop().run_in_executor(None, estado, con_bd)
            nivel = e["estado"]
            if nivel == _ultimo_nivel:
                _pendiente.update(nivel=None, veces=0)
                continue
            if _pendiente["nivel"] != nivel:
                _pendiente.update(nivel=nivel, veces=1)
                continue
            _pendiente["veces"] += 1
            if _pendiente["veces"] < 2:
                continue
            anterior, _ultimo_nivel = _ultimo_nivel, nivel
            _pendiente.update(nivel=None, veces=0)
            api = e["api"]
            detalle = f"{api['err5xx_5m']} errores 5xx de {api['req_5m']} peticiones en 5 min, p95 {api['p95_ms']} ms"
            if e.get("bd"):
                detalle += f", base {'ok' if e['bd']['ok'] else 'CAÍDA'} ({e['bd']['ms']} ms)"
            if nivel == "ok":
                await _avisar("ok", "ALDM recuperado", f"El sistema volvió a la normalidad. {detalle}")
            else:
                await _avisar(nivel, "ALDM caído" if nivel == "caido" else "ALDM degradado", detalle)
        except Exception:  # noqa: BLE001
            continue
