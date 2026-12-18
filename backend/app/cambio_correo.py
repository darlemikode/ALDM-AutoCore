"""Cambio seguro del correo de acceso (el correo es con el que se entra y se recupera la contraseña).

Flujo:
  1. solicitar(): valida que el correo nuevo no esté en uso, cancela solicitudes previas y manda
     - al correo NUEVO un enlace para confirmar (24 h): prueba que el correo existe y es de quien lo pide;
     - al correo ANTERIOR un aviso con enlace "No fui yo" que cancela la solicitud.
  2. confirmar(): aplica el cambio, cierra todas las sesiones y avisa al correo anterior con un enlace
     para revertir durante 7 días.
  3. revertir(): si fue un robo, regresa el correo anterior, invalida la contraseña (y con ella cualquier
     enlace de recuperación que el atacante haya pedido), cierra sesiones y manda al dueño un enlace
     para crear una contraseña nueva.
Los enlaces abren una página que pide un clic (POST): los antivirus de correo que visitan el enlace no
ejecutan la acción.
"""
import hashlib
import os
import secrets
from datetime import datetime, timedelta

from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import models, notifications as notif, password_tokens
from .security import generar_password_temporal, hash_password, invalidar_tokens

HORAS_CONFIRMAR = int(os.getenv("CORREO_HORAS_CONFIRMAR", "24"))
DIAS_REVERTIR = int(os.getenv("CORREO_DIAS_REVERTIR", "7"))


def _hash(token: str) -> str:
    return hashlib.sha256((token or "").encode()).hexdigest()


def ocultar(correo: str | None) -> str:
    if not correo or "@" not in correo:
        return ""
    u, d = correo.split("@", 1)
    return f"{u[:2]}{'*' * max(3, len(u) - 2)}@{d}"


def _enlace(ruta: str, token: str) -> str:
    return f"{notif._url_frontend()}/correo/{ruta}?token={token}"


def correo_en_uso(db: Session, correo: str, excepto_id: int | None = None) -> bool:
    q = db.query(models.Usuario).filter(models.Usuario.correo.ilike(correo))
    if excepto_id is not None:
        q = q.filter(models.Usuario.id_usuario != excepto_id)
    return q.first() is not None


def pendiente_de(db: Session, usuario: models.Usuario):
    return (db.query(models.CambioCorreo)
            .filter(models.CambioCorreo.id_usuario == usuario.id_usuario, models.CambioCorreo.estado == "pendiente",
                    models.CambioCorreo.expira_confirmar > datetime.utcnow())
            .order_by(models.CambioCorreo.id_cambio.desc()).first())


def solicitar(db: Session, usuario: models.Usuario, correo_nuevo: str, solicitante: models.Usuario | None) -> str:
    nuevo = (correo_nuevo or "").strip().lower()
    if "@" not in nuevo or "." not in nuevo.split("@")[-1] or len(nuevo) > 120:
        raise HTTPException(status_code=400, detail="Escribe un correo válido.")
    if usuario.correo and nuevo == usuario.correo.strip().lower():
        raise HTTPException(status_code=400, detail="Es el mismo correo que ya tiene la cuenta.")
    if correo_en_uso(db, nuevo, usuario.id_usuario):
        raise HTTPException(status_code=400, detail="Ese correo ya está registrado en otra cuenta.")

    db.query(models.CambioCorreo).filter(models.CambioCorreo.id_usuario == usuario.id_usuario,
                                         models.CambioCorreo.estado == "pendiente").update({"estado": "cancelado"})
    t_conf, t_rev = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    db.add(models.CambioCorreo(
        id_usuario=usuario.id_usuario, correo_anterior=usuario.correo, correo_nuevo=nuevo,
        token_confirmar=_hash(t_conf), token_revertir=_hash(t_rev), estado="pendiente",
        id_solicitante=solicitante.id_usuario if solicitante else None,
        expira_confirmar=datetime.utcnow() + timedelta(hours=HORAS_CONFIRMAR),
    ))
    db.commit()
    por_admin = bool(solicitante and solicitante.id_usuario != usuario.id_usuario)
    notif.enviar_confirmar_correo(nuevo, usuario.nombre_completo, _enlace("confirmar", t_conf), HORAS_CONFIRMAR)
    if usuario.correo:
        notif.enviar_aviso_cambio_solicitado(usuario.correo, usuario.nombre_completo, ocultar(nuevo),
                                             _enlace("revertir", t_rev), por_admin)
    return f"Mandamos un enlace a {ocultar(nuevo)}. El correo cambia hasta que se confirme (válido {HORAS_CONFIRMAR} h)."


def _por_token(db: Session, campo, token: str):
    if not token or len(token) > 200:
        return None
    return db.query(models.CambioCorreo).filter(campo == _hash(token)).first()


def confirmar(db: Session, token: str) -> str:
    c = _por_token(db, models.CambioCorreo.token_confirmar, token)
    if not c or c.estado != "pendiente" or c.expira_confirmar < datetime.utcnow():
        raise HTTPException(status_code=400, detail="Este enlace ya no es válido: venció, ya se usó o se canceló.")
    usuario = db.query(models.Usuario).filter(models.Usuario.id_usuario == c.id_usuario).first()
    if not usuario or not usuario.activo:
        raise HTTPException(status_code=400, detail="La cuenta no está activa.")
    if correo_en_uso(db, c.correo_nuevo, usuario.id_usuario):
        c.estado = "cancelado"
        db.commit()
        raise HTTPException(status_code=400, detail="Ese correo ya se registró en otra cuenta. Pide el cambio de nuevo con otro correo.")

    anterior = usuario.correo
    usuario.correo = c.correo_nuevo
    if anterior and (usuario.username or "").lower() == anterior.lower() and not db.query(models.Usuario).filter(
            models.Usuario.username.ilike(c.correo_nuevo), models.Usuario.id_usuario != usuario.id_usuario).first():
        usuario.username = c.correo_nuevo  # el usuario interno era el correo: lo sigue siendo
    invalidar_tokens(usuario)  # se cierran todas las sesiones abiertas
    t_rev = secrets.token_urlsafe(32)
    c.token_revertir = _hash(t_rev)
    c.estado = "aplicado"
    c.aplicado_en = datetime.utcnow()
    c.expira_revertir = datetime.utcnow() + timedelta(days=DIAS_REVERTIR)
    db.commit()
    if anterior:
        notif.enviar_aviso_correo_cambiado(anterior, usuario.nombre_completo, ocultar(c.correo_nuevo),
                                           _enlace("revertir", t_rev), DIAS_REVERTIR)
    notif.enviar_correo_confirmado(c.correo_nuevo, usuario.nombre_completo)
    return "Listo: tu correo de acceso ya es el nuevo. Por seguridad se cerraron tus sesiones; vuelve a entrar."


def revertir(db: Session, token: str) -> str:
    c = _por_token(db, models.CambioCorreo.token_revertir, token)
    if not c:
        raise HTTPException(status_code=400, detail="Este enlace no es válido.")
    if c.estado == "pendiente":
        c.estado = "cancelado"
        db.commit()
        return "Cancelamos la solicitud: tu correo no cambió. Si no fuiste tú, te recomendamos cambiar tu contraseña."
    if c.estado != "aplicado" or not c.expira_revertir or c.expira_revertir < datetime.utcnow():
        raise HTTPException(status_code=400, detail="Este enlace ya no es válido: venció o ya se usó. Contacta a soporte@aldmautocore.com.")
    usuario = db.query(models.Usuario).filter(models.Usuario.id_usuario == c.id_usuario).first()
    if not usuario or not c.correo_anterior:
        raise HTTPException(status_code=400, detail="No se pudo revertir. Contacta a soporte@aldmautocore.com.")
    if correo_en_uso(db, c.correo_anterior, usuario.id_usuario):
        raise HTTPException(status_code=400, detail="Tu correo anterior ya está en otra cuenta. Contacta a soporte@aldmautocore.com.")

    if (usuario.username or "").lower() == (usuario.correo or "").lower() and not db.query(models.Usuario).filter(
            models.Usuario.username.ilike(c.correo_anterior), models.Usuario.id_usuario != usuario.id_usuario).first():
        usuario.username = c.correo_anterior
    usuario.correo = c.correo_anterior
    # Contraseña al azar: deja sin efecto la contraseña y cualquier enlace de recuperación del atacante
    usuario.hashed_password = hash_password(generar_password_temporal())
    invalidar_tokens(usuario)
    c.estado = "revertido"
    db.query(models.CambioCorreo).filter(models.CambioCorreo.id_usuario == usuario.id_usuario,
                                         models.CambioCorreo.estado == "pendiente").update({"estado": "cancelado"})
    db.commit()
    token_reset = password_tokens.generar_token(usuario, password_tokens.TIPO_RESET)
    notif.enviar_correo_restablecer(usuario.correo, usuario.nombre_completo, token_reset)
    return "Recuperaste tu correo y cerramos todas las sesiones. Te mandamos un enlace para crear una contraseña nueva."
