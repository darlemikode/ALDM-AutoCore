from datetime import date, datetime, timedelta
from typing import Optional
from calendar import month_abbr

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload, selectinload

from .. import cache_taller, models, schemas
from ..database import get_db
from ..security import get_current_user, require_permission

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])


@router.get("/solicitudes-pendientes")
def solicitudes_pendientes(db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Solo el número que muestra la barra lateral (una consulta) — antes se
    pedía todo /resumen, que hace una docena, solo para leer este dato."""
    if not user.tiene_permiso("usuarios.ver"):
        return {"solicitudes_recuperacion_pendientes": 0}
    n = (
        db.query(func.count(models.SolicitudRecuperacion.id_solicitud))
        .filter(models.SolicitudRecuperacion.atendida == False)  # noqa: E712
        .scalar()
    )
    return {"solicitudes_recuperacion_pendientes": n or 0}


@router.get("/resumen")
@cache_taller.guardar
def resumen(db: Session = Depends(get_db), user=Depends(get_current_user)):
    hoy = datetime.utcnow()
    inicio_mes = hoy.replace(day=1, hour=0, minute=0, second=0, microsecond=0)

    total_clientes = db.query(func.count(models.Cliente.id_cliente)).filter(models.Cliente.status_cliente == 1).scalar()
    total_vehiculos = db.query(func.count(models.Vehiculo.id_vehiculo)).scalar()
    servicios_abiertos = db.query(func.count(models.Servicio.id_servicio)).filter(models.Servicio.status == "abierto").scalar()
    listas_entrega = db.query(func.count(models.Servicio.id_servicio)).filter(models.Servicio.status == "abierto", models.Servicio.etapa == "listo_entrega").scalar()
    servicios_mes = db.query(func.count(models.Servicio.id_servicio)).filter(models.Servicio.fecha_entrada_servicio >= inicio_mes).scalar()
    refacciones_bajo_stock = db.query(func.count(models.Refaccion.id_refaccion)).filter(models.Refaccion.cantidad_refaccion <= models.Refaccion.umbral_rojo).scalar()

    # Una orden cancelada ya no se le cobra a nadie: no debe contar como por cobrar.
    # El total y los abonos se suman en la base (una sola consulta), no en Python.
    det = (
        db.query(
            models.ServicioDetalle.id_servicio.label("id_servicio"),
            func.sum(
                func.coalesce(models.ServicioDetalle.costo_mano_obra, 0)
                + func.coalesce(models.ServicioDetalle.costo_refaccion, 0)
                + func.coalesce(models.ServicioDetalle.costo_extra, 0)
            ).label("subtotal"),
        )
        .group_by(models.ServicioDetalle.id_servicio)
        .subquery()
    )
    abo = (
        db.query(models.ServicioAbono.id_servicio.label("id_servicio"), func.sum(models.ServicioAbono.monto_abono).label("abonado"))
        .group_by(models.ServicioAbono.id_servicio)
        .subquery()
    )
    filas_sin_pagar = (
        db.query(models.Servicio.iva_porcentaje, det.c.subtotal, abo.c.abonado)
        .outerjoin(det, det.c.id_servicio == models.Servicio.id_servicio)
        .outerjoin(abo, abo.c.id_servicio == models.Servicio.id_servicio)
        .filter(models.Servicio.pagado == False, models.Servicio.status != "cancelado")  # noqa: E712
        .all()
    )
    saldo_pendiente_total = 0.0
    for iva, subtotal, abonado in filas_sin_pagar:
        total = float(subtotal or 0) * (1 + float(iva or 0) / 100)
        saldo_pendiente_total += max(total - float(abonado or 0), 0)

    deuda_proveedores = db.query(func.coalesce(func.sum(models.ProveedorDeuda.saldo_total), 0)).scalar()

    solicitudes_recuperacion_pendientes = 0
    if user.tiene_permiso("usuarios.ver"):
        solicitudes_recuperacion_pendientes = (
            db.query(func.count(models.SolicitudRecuperacion.id_solicitud))
            .filter(models.SolicitudRecuperacion.atendida == False)
            .scalar()
        )

    return {
        "total_clientes": total_clientes or 0,
        "total_vehiculos": total_vehiculos or 0,
        "servicios_abiertos": servicios_abiertos or 0,
        "listas_entrega": listas_entrega or 0,
        "servicios_este_mes": servicios_mes or 0,
        "solicitudes_recuperacion_pendientes": solicitudes_recuperacion_pendientes or 0,
        "refacciones_bajo_stock": refacciones_bajo_stock or 0,
        "saldo_pendiente_clientes": round(saldo_pendiente_total, 2),
        "deuda_con_proveedores": round(float(deuda_proveedores or 0), 2),
    }


@router.get("/servicios-por-estado")
@cache_taller.guardar
def servicios_por_estado(db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Conteo de órdenes agrupadas por estado, para la gráfica de pastel/barras."""
    filas = (
        db.query(models.Servicio.status, func.count(models.Servicio.id_servicio))
        .group_by(models.Servicio.status)
        .all()
    )
    conteo = {status: cantidad for status, cantidad in filas}
    return [
        {"estado": "Abierto", "cantidad": conteo.get("abierto", 0)},
        {"estado": "Cerrado", "cantidad": conteo.get("cerrado", 0)},
        {"estado": "Cancelado", "cantidad": conteo.get("cancelado", 0)},
    ]


@router.get("/servicios-mensuales")
@cache_taller.guardar
def servicios_mensuales(meses: int = 6, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Órdenes e ingresos (subtotal + IVA) por mes, para la gráfica de tendencia."""
    hoy = datetime.utcnow()
    # Construye la lista de los últimos N meses en orden cronológico (mes, año)
    periodos = []
    cursor = hoy.replace(day=1)
    for _ in range(meses):
        periodos.append((cursor.year, cursor.month))
        cursor = (cursor.replace(day=1) - timedelta(days=1)).replace(day=1)
    periodos.reverse()

    desde = datetime(periodos[0][0], periodos[0][1], 1)
    servicios = (
        db.query(models.Servicio)
        .options(selectinload(models.Servicio.detalles))
        .filter(models.Servicio.fecha_entrada_servicio >= desde)
        .all()
    )

    resumen = {p: {"cantidad": 0, "ingresos": 0.0} for p in periodos}
    for s in servicios:
        clave = (s.fecha_entrada_servicio.year, s.fecha_entrada_servicio.month)
        if clave not in resumen:
            continue
        subtotal = sum((d.costo_mano_obra or 0) + (d.costo_refaccion or 0) + (d.costo_extra or 0) for d in s.detalles)
        total = subtotal * (1 + (s.iva_porcentaje or 0) / 100)
        resumen[clave]["cantidad"] += 1
        resumen[clave]["ingresos"] += total

    return [
        {
            "mes": f"{month_abbr[mes].capitalize()} {anio}",
            "cantidad": resumen[(anio, mes)]["cantidad"],
            "ingresos": round(resumen[(anio, mes)]["ingresos"], 2),
        }
        for (anio, mes) in periodos
    ]


@router.get("/refacciones-bajo-stock-top")
@cache_taller.guardar
def refacciones_bajo_stock_top(limite: int = 8, solo_bajos: bool = False, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Las N refacciones con menor stock (gráfica de inventario). solo_bajos: solo las que están en su
    mínimo o debajo (umbral naranja), así la app no baja el catálogo completo para calcularlo."""
    R = models.Refaccion
    query = db.query(R)
    if solo_bajos:
        query = query.filter(func.coalesce(R.cantidad_refaccion, 0) <= func.coalesce(R.umbral_naranja, 4))
    filas = query.order_by(R.cantidad_refaccion.asc()).limit(min(max(limite, 1), 50)).all()
    return [{"nombre": r.nombre_refaccion, "stock": r.cantidad_refaccion, "id_refaccion": r.id_refaccion,
             "nombre_refaccion": r.nombre_refaccion, "cantidad_refaccion": r.cantidad_refaccion,
             "umbral_rojo": r.umbral_rojo, "umbral_naranja": r.umbral_naranja} for r in filas]


# --- Recordatorios de servicio recurrente ------------------------------------
@router.get("/proximos-servicios", response_model=list[schemas.ProximoServicioOut])
@cache_taller.guardar
def proximos_servicios(dias_umbral: int = 150, db: Session = Depends(get_db), user=Depends(get_current_user)):
    """Clientes que ya llevan `dias_umbral` días o más sin volver desde su
    último servicio entregado — candidatos a un recordatorio de "ya te toca
    tu próximo servicio". Se excluyen los que ya tienen una orden abierta
    (ya están en el taller) y los que ya se marcaron como contactados para
    ese mismo ciclo (mismo `fecha_base`)."""
    hoy = datetime.utcnow()
    S, V, C = models.Servicio, models.Vehiculo, models.Cliente
    # Todo lo filtra la base: último servicio entregado por vehículo, sin orden abierta, cliente activo.
    ultimo = (
        db.query(S.id_vehiculo.label("id_vehiculo"), func.max(S.fecha_salida_servicio).label("fecha"))
        .filter(S.status == "cerrado", S.fecha_salida_servicio.isnot(None))
        .group_by(S.id_vehiculo)
        .subquery()
    )
    con_orden_abierta = db.query(S.id_vehiculo).filter(S.status == "abierto", S.id_vehiculo.isnot(None))
    filas = (
        db.query(V, C, ultimo.c.fecha, S.km_proximo_servicio)
        .join(ultimo, ultimo.c.id_vehiculo == V.id_vehiculo)
        .join(C, C.id_cliente == V.id_cliente)
        .join(S, (S.id_vehiculo == V.id_vehiculo) & (S.fecha_salida_servicio == ultimo.c.fecha) & (S.status == "cerrado"))
        .filter(C.status_cliente == 1, ultimo.c.fecha <= hoy - timedelta(days=dias_umbral), V.id_vehiculo.notin_(con_orden_abierta))
        .all()
    )
    contactados = {(r.id_vehiculo, r.fecha_base) for r in db.query(models.RecordatorioContactado).all()}
    vistos = set()
    resultado = []
    for v, c, fecha, km in filas:
        if v.id_vehiculo in vistos or (v.id_vehiculo, fecha) in contactados:
            continue  # dos órdenes cerradas con la misma fecha: una sola fila
        vistos.add(v.id_vehiculo)
        resultado.append(schemas.ProximoServicioOut(
            id_cliente=c.id_cliente,
            id_vehiculo=v.id_vehiculo,
            nombre_cliente=f"{c.nombre_cliente} {c.paterno_cliente or ''}".strip(),
            telefono1=c.telefono1,
            placas_vehiculo=v.placas_vehiculo,
            numero_cuenta_vehiculo=v.numero_cuenta,
            fecha_ultimo_servicio=fecha,
            dias_desde_ultimo_servicio=(hoy - fecha).days,
            km_proximo_servicio=km,
        ))

    resultado.sort(key=lambda r: r.dias_desde_ultimo_servicio, reverse=True)
    return resultado


class MarcarContactadoIn(BaseModel):
    fecha_base: datetime


@router.post("/proximos-servicios/{id_vehiculo}/contactado")
def marcar_contactado(id_vehiculo: int, payload: MarcarContactadoIn, db: Session = Depends(get_db), user=Depends(require_permission("clientes.editar"))):
    vehiculo = db.query(models.Vehiculo).filter(models.Vehiculo.id_vehiculo == id_vehiculo).first()
    if not vehiculo:
        raise HTTPException(status_code=404, detail="Vehículo no encontrado")
    db.add(models.RecordatorioContactado(
        id_cliente=vehiculo.id_cliente, id_vehiculo=id_vehiculo, fecha_base=payload.fecha_base, contactado_por=user.username,
    ))
    db.commit()
    return {"status": "ok"}


@router.get("/trabajos-por-empleado")
def trabajos_por_empleado(
    id_empleado: Optional[int] = None,
    desde: Optional[date] = None,
    hasta: Optional[date] = None,
    incluir_terminadas: bool = False,
    db: Session = Depends(get_db),
    user=Depends(require_permission("servicios.ver")),
):
    """Órdenes que cada trabajador tiene a su cargo. Por defecto solo las que se están
    realizando (abiertas); con `incluir_terminadas` también las cerradas. Las fechas filtran
    por traslape con el periodo de la orden (entrada → salida, o hasta hoy si sigue abierta)."""
    q = (
        db.query(models.Servicio)
        .options(
            joinedload(models.Servicio.empleado_responsable),
            joinedload(models.Servicio.vehiculo).joinedload(models.Vehiculo.marca),
            joinedload(models.Servicio.vehiculo).joinedload(models.Vehiculo.modelo),
            joinedload(models.Servicio.cliente),
        )
        .filter(models.Servicio.status != "cancelado")
    )
    if not incluir_terminadas:
        q = q.filter(models.Servicio.status == "abierto")
    if id_empleado == 0:
        q = q.filter(models.Servicio.id_empleado_responsable.is_(None))
    elif id_empleado is not None:
        q = q.filter(models.Servicio.id_empleado_responsable == id_empleado)
    if hasta is not None:
        q = q.filter(models.Servicio.fecha_entrada_servicio < datetime.combine(hasta + timedelta(days=1), datetime.min.time()))
    if desde is not None:
        q = q.filter((models.Servicio.fecha_salida_servicio.is_(None)) | (models.Servicio.fecha_salida_servicio >= datetime.combine(desde, datetime.min.time())))
    ordenes = q.order_by(models.Servicio.fecha_entrada_servicio.desc()).limit(500).all()

    def _nombre(e):
        return " ".join(x for x in [e.nombre, e.paterno] if x)

    trabajos = []
    for o in ordenes:
        v, c, e = o.vehiculo, o.cliente, o.empleado_responsable
        trabajos.append({
            "id_servicio": o.id_servicio,
            "id_empleado": o.id_empleado_responsable,
            "empleado": _nombre(e) if e else "Sin asignar",
            "vehiculo": " ".join(x for x in [(v.marca.nombre_marca if v and v.marca else None), (v.modelo.nombre_modelo if v and v.modelo else None)] if x) if v else "",
            "placas": v.placas_vehiculo if v else None,
            "cliente": " ".join(x for x in [c.nombre_cliente, c.paterno_cliente] if x) if c else "",
            "nombre_servicio": o.nombre_servicio,
            "status": o.status,
            "etapa": o.etapa,
            "fecha_entrada": o.fecha_entrada_servicio.strftime("%Y-%m-%dT%H:%M:%S") + "Z" if o.fecha_entrada_servicio else None,
            "fecha_salida": o.fecha_salida_servicio.strftime("%Y-%m-%dT%H:%M:%S") + "Z" if o.fecha_salida_servicio else None,
        })
    empleados = (
        db.query(models.Empleado).filter(models.Empleado.activo == True).order_by(models.Empleado.nombre).all()  # noqa: E712
    )
    return {
        "empleados": [{"id_empleado": e.id_empleado, "nombre": _nombre(e), "puesto": e.puesto} for e in empleados],
        "trabajos": trabajos,
    }
