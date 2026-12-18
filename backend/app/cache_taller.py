"""Memoria corta (30 s) para los totales del panel (dashboard), por taller y usuario.

El panel pide ~6 totales a la vez cada que se abre o recibe un aviso de cambio; con la base
Basic (5 DTU) esas consultas en paralelo se forman en fila. Cualquier escritura exitosa del
taller (POST/PUT/PATCH/DELETE) borra su memoria, así que los números nunca quedan viejos
después de un cambio (ver main.avisar_cambios_globales).
"""
import functools
import time

SEGUNDOS = 30
_DATOS: dict = {}


def guardar(fn):
    @functools.wraps(fn)  # conserva la firma: FastAPI sigue viendo los mismos parámetros
    def envoltura(*args, **kwargs):
        from .tenancy import taller_actual
        params = tuple(sorted((k, v) for k, v in kwargs.items() if k not in ("db", "user")))
        clave = (taller_actual(kwargs["db"]), fn.__name__, getattr(kwargs.get("user"), "id_usuario", None), params)
        guardado = _DATOS.get(clave)
        if guardado and time.time() - guardado[0] < SEGUNDOS:
            return guardado[1]
        resultado = fn(*args, **kwargs)
        if len(_DATOS) > 3000:
            _DATOS.clear()
        _DATOS[clave] = (time.time(), resultado)
        return resultado
    return envoltura


def invalidar(id_taller) -> None:
    for clave in [k for k in _DATOS if k[0] == id_taller]:
        _DATOS.pop(clave, None)
