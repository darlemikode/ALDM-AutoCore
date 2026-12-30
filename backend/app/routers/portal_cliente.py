"""
Endpoints para la app de clientes — cuentas separadas de los usuarios del
taller (ver security.py: get_current_cliente / create_client_access_token).

El cliente NUNCA se registra solo: alguien del taller genera su código de
invitación desde el panel/app (ver POST /api/clientes/{id}/invitar), y el
cliente lo usa aquí una sola vez para activar su cuenta con una contraseña
propia.
"""
from datetime import datetime, timedelta
import io
from typing import Optional

import re

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse, StreamingResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from .. import models, schemas
from ..database import get_db
from ..rate_limit import limiter
from .. import lockout
from ..push_notifications import enviar_push
from ..security import (
    create_client_access_token, get_current_cliente, hash_password, verify_password,
)

router = APIRouter(prefix="/api/portal-cliente", tags=["portal de clientes"])

_CODIGO_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


@router.get("/taller")
@limiter.limit("30/minute")
def info_taller(request: Request, db: Session = Depends(get_db)):
    """Datos públicos mínimos del taller del código (encabezado X-Taller) para que la app de
    clientes confirme "este es mi taller" antes de activar la cuenta. No expone nada más."""
    from ..suscripciones import estado_taller
    from ..tenancy import taller_actual

    tid = taller_actual(db)
    if not tid:
        raise HTTPException(status_code=404, detail="Escribe o escanea el código de tu taller.")
    taller = db.get(models.Taller, tid)
    if not taller:
        raise HTTPException(status_code=404, detail="No encontramos un taller con ese código.")
    cfg = db.query(models.ConfiguracionTaller).first()
    estado = estado_taller(db, tid)
    nombre = taller.nombre_comercial
    if cfg and cfg.nombre_taller and cfg.nombre_taller.strip() and cfg.nombre_taller != "Mi Taller":
        nombre = cfg.nombre_taller
    return {
        "codigo": taller.codigo, "nombre": nombre, "ruta_logo": cfg.ruta_logo if cfg else None,
        "direccion": cfg.direccion if cfg else None, "telefono": (cfg.telefono if cfg else None) or taller.telefono,
        "disponible": bool(taller.activo and not (estado and estado.get("bloqueado"))),
    }


@router.get("/qr/{codigo}", response_class=HTMLResponse)
@limiter.limit("60/minute")
def abrir_app_desde_qr(request: Request, codigo: str):
    """Página a la que apunta el QR del taller: abre la app de clientes con el código ya puesto."""
    if not _CODIGO_RE.match(codigo):
        raise HTTPException(status_code=404, detail="Código no válido.")
    esquema = f"aldmcliente://taller/{codigo}"
    return HTMLResponse(
        "<!doctype html><html lang='es'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
        f"<title>ALDM AutoCore</title><meta http-equiv='refresh' content='0;url={esquema}'></head>"
        "<body style='font-family:system-ui;text-align:center;padding:40px 20px'>"
        f"<h2>Abriendo tu taller…</h2><p><a href='{esquema}'>Toca aquí si no se abre la app</a></p>"
        f"<p style='color:#666'>Código del taller: <b>{codigo}</b></p></body></html>",
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )


def _buscar_por_identificador(db: Session, identificador: str):
    identificador = identificador.strip()
    return (
        db.query(models.Cliente)
        .filter(or_(models.Cliente.telefono1 == identificador, models.Cliente.correo_cliente == identificador))
        .first()
    )


VIGENCIA_INVITACION_HORAS = 72
_MSJ_ACTIVAR = "No pudimos validar tus datos. Revisa el código o pide al taller una invitación nueva."


@router.post("/activar", response_model=schemas.ClienteTokenOut)
@limiter.limit("5/minute")
def activar_cuenta(request: Request, payload: schemas.ActivarCuentaIn, db: Session = Depends(get_db)):
    clave = "cli-act:" + payload.identificador.strip()
    if lockout.segundos_bloqueado(clave):
        raise HTTPException(status_code=429, detail="Demasiados intentos. Pide al taller una invitación nueva.")
    cliente = _buscar_por_identificador(db, payload.identificador)
    # Mismo mensaje en todos los fallos: no se revela si el cliente existe ni si el código está cerca
    if not cliente or not cliente.codigo_invitacion:
        lockout.registrar_fallo(clave)
        raise HTTPException(status_code=400, detail=_MSJ_ACTIVAR)
    if cliente.fecha_invitacion and datetime.utcnow() - cliente.fecha_invitacion > timedelta(hours=VIGENCIA_INVITACION_HORAS):
        cliente.codigo_invitacion = None  # caducó
        db.commit()
        raise HTTPException(status_code=400, detail=_MSJ_ACTIVAR)
    if cliente.codigo_invitacion != payload.codigo_invitacion.strip():
        if lockout.registrar_fallo(clave):
            cliente.codigo_invitacion = None  # demasiados intentos: se anula el código
            db.commit()
        raise HTTPException(status_code=400, detail=_MSJ_ACTIVAR)
    if len(payload.password_nueva) < 6:
        raise HTTPException(status_code=400, detail="La contraseña debe tener al menos 6 caracteres.")

    cliente.hashed_password = hash_password(payload.password_nueva)
    cliente.cuenta_activada = True
    cliente.codigo_invitacion = None  # de un solo uso
    lockout.limpiar(clave)
    db.commit()

    token = create_client_access_token(cliente.id_cliente)
    return schemas.ClienteTokenOut(access_token=token, id_cliente=cliente.id_cliente, nombre_cliente=cliente.nombre_cliente)


@router.post("/login", response_model=schemas.ClienteTokenOut)
@limiter.limit("10/minute")
def login(request: Request, payload: schemas.ClienteLoginIn, db: Session = Depends(get_db)):
    clave = "cli:" + payload.identificador.strip()
    espera = lockout.segundos_bloqueado(clave)
    if espera:
        raise HTTPException(status_code=429, detail=f"Cuenta bloqueada temporalmente. Intenta de nuevo en {max(1, espera // 60)} min.", headers={"Retry-After": str(espera)})
    cliente = _buscar_por_identificador(db, payload.identificador)
    if not cliente or not cliente.cuenta_activada or not cliente.hashed_password or not verify_password(payload.password, cliente.hashed_password):
        lockout.registrar_fallo(clave)
        raise HTTPException(status_code=401, detail="Usuario o contraseña incorrectos.")
    lockout.limpiar(clave)

    token = create_client_access_token(cliente.id_cliente)
    return schemas.ClienteTokenOut(access_token=token, id_cliente=cliente.id_cliente, nombre_cliente=cliente.nombre_cliente)


@router.get("/me", response_model=schemas.ClientePerfilOut)
def me(cliente: models.Cliente = Depends(get_current_cliente)):
    return cliente


@router.post("/push-token")
def registrar_push_token(payload: schemas.PushTokenIn, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    cliente.push_token = payload.push_token
    db.commit()
    return {"status": "ok"}


@router.get("/mis-vehiculos", response_model=list[schemas.VehiculoOut])
def mis_vehiculos(db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    return db.query(models.Vehiculo).filter(models.Vehiculo.id_cliente == cliente.id_cliente).all()


@router.get("/mis-servicios", response_model=list[schemas.ServicioCompletoOut])
def mis_servicios(db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    servicios = (
        db.query(models.Servicio)
        .options(
            joinedload(models.Servicio.detalles), joinedload(models.Servicio.vehiculo),
            joinedload(models.Servicio.historial_etapas),
        )
        .filter(models.Servicio.id_cliente == cliente.id_cliente)
        .order_by(models.Servicio.fecha_entrada_servicio.desc())
        .all()
    )
    # Sin costos calculados aquí a propósito — el cliente no necesita ver
    # el desglose de precios en la lista, solo el estatus. El detalle sí
    # los trae (ver /mis-servicios/{id}).
    return servicios


@router.get("/mis-servicios/{servicio_id}", response_model=schemas.ServicioCompletoOut)
def mi_servicio_detalle(servicio_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    from .servicios import _con_costos  # import diferido: evita ciclos entre routers

    servicio = (
        db.query(models.Servicio)
        .options(
            joinedload(models.Servicio.detalles), joinedload(models.Servicio.abonos),
            joinedload(models.Servicio.vehiculo), joinedload(models.Servicio.historial_etapas),
        )
        .filter(models.Servicio.id_servicio == servicio_id)
        .first()
    )
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")
    return _con_costos(servicio)


@router.get("/mis-servicios/{servicio_id}/nota-remision")
def descargar_mi_nota_remision(servicio_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    from .servicios import _calcular_costos, _nombre_pdf
    from ..inspeccion_pdf import inspeccion_de_servicio
    from ..nota_remision_pdf import generar_nota_remision_pdf

    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")
    if servicio.status != "cerrado":
        raise HTTPException(status_code=400, detail="La nota de remisión solo está disponible cuando tu servicio ya fue entregado.")

    # La misma nota que entrega el taller: con sus datos (logo, dirección, nota simple) y la inspección
    taller = db.query(models.ConfiguracionTaller).first()
    pdf_bytes = generar_nota_remision_pdf(servicio, _calcular_costos(servicio), taller, inspeccion_de_servicio(db, models, servicio_id))
    return StreamingResponse(
        io.BytesIO(pdf_bytes),
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{_nombre_pdf(servicio, "Nota")}"'},
    )


# --- Chat (el cliente manda como autor_tipo="cliente") ------------------------
@router.get("/mis-servicios/{servicio_id}/chat", response_model=list[schemas.MensajeChatOut])
def chat_de_mi_servicio(servicio_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")
    return (
        db.query(models.MensajeChat)
        .filter(models.MensajeChat.id_servicio == servicio_id)
        .order_by(models.MensajeChat.fecha)
        .all()
    )


@router.post("/mis-servicios/{servicio_id}/chat", response_model=schemas.MensajeChatOut, status_code=201)
async def enviar_mensaje_cliente(servicio_id: int, payload: schemas.MensajeChatIn, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    from ..ws_manager import manager  # import diferido: mismo motivo

    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")

    mensaje = models.MensajeChat(
        id_servicio=servicio_id,
        autor_tipo="cliente",
        autor_nombre=cliente.nombre_cliente,
        tipo=payload.tipo,  # "alerta" = botón de aviso urgente al mecánico
        texto=payload.texto,
    )
    db.add(mensaje)
    db.commit()
    db.refresh(mensaje)

    await manager.difundir(servicio_id, {
        "tipo": "chat",
        "id_mensaje": mensaje.id_mensaje,
        "autor_tipo": "cliente",
        "autor_nombre": mensaje.autor_nombre,
        "mensaje_tipo": mensaje.tipo,
        "texto": mensaje.texto,
        "fecha": mensaje.fecha.isoformat(),
    })
    return mensaje


@router.post("/mis-servicios/{servicio_id}/chat/foto", response_model=schemas.MensajeChatOut, status_code=201)
async def enviar_foto_cliente(
    servicio_id: int,
    archivo: UploadFile = File(...),
    texto: str = Form(None),
    db: Session = Depends(get_db),
    cliente: models.Cliente = Depends(get_current_cliente),
):
    """El cliente manda una foto por el chat de su orden (misma validación de imagen que el taller)."""
    from ..ws_manager import manager  # import diferido: mismo motivo
    from .servicios import guardar_foto_chat

    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")
    nombre = await guardar_foto_chat(archivo)
    mensaje = models.MensajeChat(
        id_servicio=servicio_id, autor_tipo="cliente", autor_nombre=cliente.nombre_cliente,
        tipo="foto", texto=(texto or "").strip()[:500] or "📷 Foto", ruta_foto=nombre,
    )
    db.add(mensaje)
    db.commit()
    db.refresh(mensaje)
    await manager.difundir(servicio_id, {
        "tipo": "chat", "id_mensaje": mensaje.id_mensaje, "autor_tipo": "cliente", "autor_nombre": mensaje.autor_nombre,
        "mensaje_tipo": mensaje.tipo, "texto": mensaje.texto, "ruta_foto": mensaje.ruta_foto, "fecha": mensaje.fecha.isoformat(),
    })
    return mensaje


# --- Agendar servicio (el cliente propone, el taller confirma) ---------------
@router.get("/tipos-servicio")
def tipos_servicio_disponibles(db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    """El catálogo real de tipos de servicio (/api/tipos-servicio/) es solo
    para el personal del taller — esta copia de lectura es para que el
    cliente pueda elegir uno al agendar, sin darle acceso al resto del
    panel de administración."""
    return db.query(models.TipoServicio).order_by(models.TipoServicio.nombre_tipo).all()


@router.get("/mis-citas", response_model=list[schemas.CitaOut])
def mis_citas(db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    return (
        db.query(models.CitaSolicitada)
        .filter(models.CitaSolicitada.id_cliente == cliente.id_cliente)
        .order_by(models.CitaSolicitada.fecha_creacion.desc())
        .all()
    )


@router.post("/mis-citas", response_model=schemas.CitaOut, status_code=201)
async def solicitar_cita(payload: schemas.CitaIn, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    if payload.id_vehiculo:
        vehiculo = db.query(models.Vehiculo).filter(models.Vehiculo.id_vehiculo == payload.id_vehiculo).first()
        if not vehiculo or vehiculo.id_cliente != cliente.id_cliente:
            raise HTTPException(status_code=400, detail="Ese vehículo no pertenece a tu cuenta.")

    cita = models.CitaSolicitada(
        id_cliente=cliente.id_cliente,
        id_vehiculo=payload.id_vehiculo,
        id_tipo_servicio=payload.id_tipo_servicio,
        descripcion=payload.descripcion,
        fecha_propuesta=payload.fecha_propuesta,
    )
    db.add(cita)

    # Aviso al taller: campanita (web y app) + push a quien tenga la app con
    # permiso de crear servicios (antes esto no avisaba a nadie, la cita
    # solo se veía si alguien entraba a revisar la lista manualmente).
    resumen = cliente.nombre_cliente + (f" · {payload.descripcion}" if payload.descripcion else "")
    db.add(models.Notificacion(
        id_taller=cliente.id_taller, tipo="cita_solicitada",
        titulo=f"Nueva cita: {cliente.nombre_cliente}"[:150], mensaje=resumen[:300],
    ))
    tokens = [u.push_token for u in (
        db.query(models.Usuario).join(models.UsuarioTaller)
        .filter(
            models.UsuarioTaller.id_taller == cliente.id_taller, models.UsuarioTaller.activo == True,
            models.Usuario.activo == True, models.Usuario.push_token.isnot(None),
        ).all()
    )]  # noqa: E712

    db.commit()
    db.refresh(cita)

    for token in set(tokens):
        await enviar_push(token, "Nueva solicitud de cita", resumen, {"tipo": "cita_solicitada"})

    return cita


# --- Inspección digital (solo lectura para el cliente, nunca editable) ------
@router.get("/mis-servicios/{servicio_id}/inspeccion", response_model=Optional[schemas.InspeccionOut])
def mi_inspeccion(servicio_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")

    inspeccion = (
        db.query(models.Inspeccion)
        .options(joinedload(models.Inspeccion.resultados).joinedload(models.InspeccionResultado.item))
        .filter(models.Inspeccion.id_servicio == servicio_id)
        .order_by(models.Inspeccion.fecha.desc())
        .first()
    )
    return inspeccion  # None si todavía no le han hecho una — no es un error


@router.get("/inspecciones/{inspeccion_id}/fotos", response_model=list[schemas.FotoOut])
def fotos_de_mi_inspeccion(inspeccion_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    """Solo lectura — el cliente ve las fotos que el taller subió durante
    la inspección de su propio vehículo, nunca puede subir ni borrar."""
    inspeccion = db.query(models.Inspeccion).filter(models.Inspeccion.id_inspeccion == inspeccion_id).first()
    if not inspeccion or not inspeccion.vehiculo or inspeccion.vehiculo.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Inspección no encontrada")

    return (
        db.query(models.Foto)
        .filter(models.Foto.entidad_tipo == "inspeccion", models.Foto.entidad_id == inspeccion_id)
        .order_by(models.Foto.fecha.desc())
        .all()
    )


@router.get("/mis-servicios/{servicio_id}/visual")
def mi_seguimiento_visual(servicio_id: int, db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    """Lo que el cliente ve en el auto 3D de su app: avance del vehículo, daños de recepción (con fotos) y
    las fotos de los puntos de la inspección que quedaron en Regular/Mal. Solo lectura."""
    from .recepcion import recepcion_publica  # import diferido: evita ciclos entre routers

    servicio = db.query(models.Servicio).filter(models.Servicio.id_servicio == servicio_id).first()
    if not servicio or servicio.id_cliente != cliente.id_cliente:
        raise HTTPException(status_code=404, detail="Servicio no encontrado")

    fotos_puntos: dict = {}
    inspeccion = (
        db.query(models.Inspeccion)
        .options(joinedload(models.Inspeccion.resultados))
        .filter(models.Inspeccion.id_servicio == servicio_id)
        .order_by(models.Inspeccion.fecha.desc())
        .first()
    )
    if inspeccion:
        malos = {str(r.id_item) for r in inspeccion.resultados if r.estado in ("regular", "mal")}
        for f in (
            db.query(models.Foto)
            .filter(models.Foto.entidad_tipo == "inspeccion_item", models.Foto.entidad_id == inspeccion.id_inspeccion)
            .order_by(models.Foto.fecha.asc())
            .all()
        ):
            if str(f.descripcion) in malos:
                fotos_puntos.setdefault(str(f.descripcion), []).append(f"/uploads/{f.ruta_archivo}")
    return {"recepcion": recepcion_publica(db, servicio), "fotos_puntos": fotos_puntos}


# --- Promociones (solo lectura, para el inicio de la app) -------------------
@router.get("/promociones", response_model=list[schemas.PromocionOut])
def promociones_vigentes(db: Session = Depends(get_db), cliente: models.Cliente = Depends(get_current_cliente)):
    hoy = datetime.utcnow().date()
    promos = (
        db.query(models.Promocion)
        .filter(models.Promocion.activa == True)  # noqa: E712 — SQL Server no acepta "IS 1"
        .order_by(models.Promocion.orden, models.Promocion.fecha_creacion.desc())
        .all()
    )

    # "Nuevo cliente" = nunca ha tenido un servicio en el taller todavía —
    # así una promo de "10% en tu primer servicio" no se le sigue mostrando
    # a alguien que ya es cliente frecuente.
    es_cliente_nuevo = db.query(models.Servicio).filter(models.Servicio.id_cliente == cliente.id_cliente).first() is None

    # Filtra por vigencia y por "solo nuevos clientes" aquí (no en SQL) para
    # poder tratar fechas nulas como "sin límite" de forma simple.
    vigentes = [
        p for p in promos
        if (not p.fecha_inicio or p.fecha_inicio <= hoy)
        and (not p.fecha_fin or p.fecha_fin >= hoy)
        and (not p.solo_nuevos_clientes or es_cliente_nuevo)
    ]
    return vigentes
