"""Reportes del taller (Mi dashboard).

Una sola petición trae todo el reporte del periodo: unas 4 consultas cortas a la base (órdenes,
conceptos con su refacción, vehículos y categorías) y el resto se agrupa en Python. Funciona igual
en SQLite y SQL Server y no dispara una consulta por cada gráfica.

"Qué se hace más" se mide por la CATEGORÍA DE LA REFACCIÓN de cada concepto (Frenos, Suspensión,
Aire acondicionado…), que el taller sí captura siempre. Los conceptos sin refacción cuentan como
"Mano de obra (sin refacción)".

Permisos: `reportes.ver` para entrar; los importes solo salen con `reportes.ver_montos` — sin él
esos campos vienen en null.
"""
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func
from sqlalchemy.orm import Session, aliased

from .. import cache_taller, models
from ..database import get_db
from ..security import require_permission

router = APIRouter(prefix="/api/reportes", tags=["reportes"])
MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"]
SIN_REFACCION = "Mano de obra (sin refacción)"
SIN_CATEGORIA = "Sin categoría"


def _numero(texto) -> Optional[float]:
    try:
        return float(str(texto).replace(",", "").strip())
    except (TypeError, ValueError):
        return None


def _prom(valores) -> Optional[float]:
    valores = [v for v in valores if v is not None]
    return round(sum(valores) / len(valores), 1) if valores else None


@router.get("/resumen")
@cache_taller.guardar
def resumen(
    desde: Optional[date] = Query(None),
    hasta: Optional[date] = Query(None),
    id_empleado: Optional[int] = None,
    categoria: Optional[str] = None,
    incluir_cancelados: bool = False,
    db: Session = Depends(get_db),
    user=Depends(require_permission("reportes.ver")),
):
    montos = user.tiene_permiso("reportes.ver_montos")
    S, D, V, R = models.Servicio, models.ServicioDetalle, models.Vehiculo, models.Refaccion

    # 1) Órdenes del periodo (solo las columnas que se usan)
    criterios = [
        (desde, lambda v: S.fecha_entrada_servicio >= datetime.combine(v, datetime.min.time())),
        (hasta, lambda v: S.fecha_entrada_servicio < datetime.combine(v + timedelta(days=1), datetime.min.time())),
        (id_empleado, lambda v: S.id_empleado_responsable == v),
        (None if incluir_cancelados else True, lambda _: S.status != "cancelado"),
    ]
    filtro_ordenes = [crear(v) for v, crear in criterios if v is not None]
    ordenes = {o.id_servicio: o for o in db.query(
        S.id_servicio, S.id_vehiculo, S.id_cliente, S.status, S.fecha_entrada_servicio, S.fecha_salida_servicio,
        S.iva_porcentaje, S.es_garantia, S.km_llegada,
    ).filter(*filtro_ordenes).all()}

    # 2) Conceptos de esas órdenes con la categoría de su refacción (directa o vía inventario)
    R_inv = aliased(R)
    conceptos = (
        db.query(D.id_servicio, D.cantidad, D.costo_mano_obra, D.costo_refaccion, D.costo_extra, D.descripcion,
                 D.id_refaccion, D.id_inventario_refaccion,
                 func.coalesce(R.categoria, R_inv.categoria).label("categoria"),
                 func.coalesce(R.nombre_refaccion, R_inv.nombre_refaccion).label("refaccion"))
        .join(S, S.id_servicio == D.id_servicio)
        .outerjoin(R, R.id_refaccion == D.id_refaccion)
        .outerjoin(models.InventarioRefaccion, models.InventarioRefaccion.id_inventario_refaccion == D.id_inventario_refaccion)
        .outerjoin(R_inv, R_inv.id_refaccion == models.InventarioRefaccion.id_refaccion)
        .filter(*filtro_ordenes)
        .all()
    ) if ordenes else []

    def categoria_de(c) -> str:
        if not (c.id_refaccion or c.id_inventario_refaccion):
            return SIN_REFACCION
        return (c.categoria or "").strip() or SIN_CATEGORIA

    if categoria:
        con_categoria = {c.id_servicio for c in conceptos if categoria_de(c) == categoria}
        ordenes = {k: o for k, o in ordenes.items() if k in con_categoria}
        conceptos = [c for c in conceptos if c.id_servicio in ordenes]

    factor = lambda id_s: 1 + (ordenes[id_s].iva_porcentaje or 0) / 100  # noqa: E731
    importe = lambda c: ((c.costo_mano_obra or 0) + (c.costo_refaccion or 0) + (c.costo_extra or 0)) * factor(c.id_servicio)  # noqa: E731
    total_orden = Counter()
    mano_obra = refacciones_total = 0.0
    for c in conceptos:
        total_orden[c.id_servicio] += importe(c)
        mano_obra += (c.costo_mano_obra or 0) * factor(c.id_servicio)
        refacciones_total += (c.costo_refaccion or 0) * factor(c.id_servicio)

    # 3) Vehículos con marca, modelo y dueño
    ids_veh = {o.id_vehiculo for o in ordenes.values() if o.id_vehiculo}
    vehiculos = {}
    if ids_veh:
        filas = (db.query(V.id_vehiculo, V.placas_vehiculo, V.id_year_vehiculo, models.VehiculoMarca.nombre_marca,
                          models.VehiculoModelo.nombre_modelo, models.Cliente.nombre_cliente, models.Cliente.paterno_cliente)
                 .outerjoin(models.VehiculoMarca, models.VehiculoMarca.id_marca_vehiculo == V.id_marca_vehiculo)
                 .outerjoin(models.VehiculoModelo, models.VehiculoModelo.id_modelo_vehiculo == V.id_modelo_vehiculo)
                 .outerjoin(models.Cliente, models.Cliente.id_cliente == V.id_cliente)
                 .filter(V.id_vehiculo.in_(ids_veh)).all())
        vehiculos = {f.id_vehiculo: f for f in filas}

    # 4) Categorías para el filtro (las del catálogo de refacciones)
    categorias = sorted({(c or "").strip() for (c,) in db.query(R.categoria).distinct().all() if (c or "").strip()})

    # --- Agrupaciones ---
    def dias(o):
        if o.status == "cerrado" and o.fecha_salida_servicio and o.fecha_entrada_servicio:
            return max((o.fecha_salida_servicio - o.fecha_entrada_servicio).total_seconds() / 86400, 0)
        return None

    lista = list(ordenes.values())
    veh = lambda o: vehiculos.get(o.id_vehiculo)  # noqa: E731
    marca_de = lambda o: (veh(o) and veh(o).nombre_marca) or "Sin marca"  # noqa: E731
    modelo_de = lambda o: (veh(o) and veh(o).nombre_modelo) or "Sin modelo"  # noqa: E731
    dinero = (lambda x: round(x, 2)) if montos else (lambda x: None)

    # Vehículos: por marca → modelos
    marcas = defaultdict(lambda: {"ordenes": 0, "ingresos": 0.0, "vehiculos": set(), "modelos": defaultdict(lambda: {"ordenes": 0, "ingresos": 0.0, "vehiculos": set()})})
    for o in lista:
        m = marcas[marca_de(o)]
        for g in (m, m["modelos"][modelo_de(o)]):
            g["ordenes"] += 1
            g["ingresos"] += total_orden[o.id_servicio]
            g["vehiculos"].add(o.id_vehiculo)
    por_marca = sorted(({
        "marca": nombre, "ordenes": g["ordenes"], "vehiculos": len(g["vehiculos"]), "ingresos": dinero(g["ingresos"]),
        "modelos": sorted(({"modelo": mn, "ordenes": x["ordenes"], "vehiculos": len(x["vehiculos"]), "ingresos": dinero(x["ingresos"])}
                           for mn, x in g["modelos"].items()), key=lambda x: -x["ordenes"]),
    } for nombre, g in marcas.items()), key=lambda x: -x["ordenes"])

    # Vehículos: por año
    anios = defaultdict(lambda: {"ordenes": 0, "vehiculos": set()})
    for o in lista:
        anio = str((veh(o) and veh(o).id_year_vehiculo) or "Sin año")
        anios[anio]["ordenes"] += 1
        anios[anio]["vehiculos"].add(o.id_vehiculo)
    por_anio = sorted(({"anio": a, "ordenes": g["ordenes"], "vehiculos": len(g["vehiculos"])} for a, g in anios.items()),
                      key=lambda x: (x["anio"] == "Sin año", x["anio"]))

    # Vehículos que más regresan
    visitas = Counter(o.id_vehiculo for o in lista if o.id_vehiculo)
    gasto, ultima = Counter(), {}
    for o in lista:
        gasto[o.id_vehiculo] += total_orden[o.id_servicio]
        if o.fecha_entrada_servicio and o.fecha_entrada_servicio > ultima.get(o.id_vehiculo, datetime.min):
            ultima[o.id_vehiculo] = o.fecha_entrada_servicio
    top = [{
        "id_vehiculo": id_v, "visitas": n, "gasto": dinero(gasto[id_v]),
        "vehiculo": " ".join(x for x in (v and v.nombre_marca, v and v.nombre_modelo, v and v.id_year_vehiculo) if x) or "Vehículo",
        "placas": v.placas_vehiculo if v else None,
        "cliente": " ".join(x for x in (v and v.nombre_cliente, v and v.paterno_cliente) if x) or None,
        "ultima": ultima[id_v].isoformat() if id_v in ultima else None,
    } for id_v, n in visitas.most_common(15) for v in [vehiculos.get(id_v)]]

    # Refacciones: por categoría, marca × categoría y las más usadas
    cats = defaultdict(lambda: {"ordenes": set(), "conceptos": 0, "piezas": 0, "importe": 0.0})
    marca_cat = defaultdict(set)
    refs = defaultdict(lambda: {"categoria": None, "ordenes": set(), "piezas": 0, "importe": 0.0})
    for c in conceptos:
        cat = categoria_de(c)
        g = cats[cat]
        g["ordenes"].add(c.id_servicio)
        g["conceptos"] += 1
        g["piezas"] += c.cantidad or 1
        g["importe"] += importe(c)
        marca_cat[(marca_de(ordenes[c.id_servicio]), cat)].add(c.id_servicio)
        if cat != SIN_REFACCION:
            r = refs[(c.refaccion or c.descripcion or "Refacción").strip()]
            r["categoria"] = cat
            r["ordenes"].add(c.id_servicio)
            r["piezas"] += c.cantidad or 1
            r["importe"] += importe(c)
    dias_por_cat = {cat: _prom([dias(ordenes[i]) for i in g["ordenes"]]) for cat, g in cats.items()}
    por_categoria = sorted(({
        "categoria": cat, "ordenes": len(g["ordenes"]), "conceptos": g["conceptos"], "piezas": g["piezas"],
        "importe": dinero(g["importe"]), "dias_promedio": dias_por_cat[cat],
        "garantias": sum(1 for i in g["ordenes"] if ordenes[i].es_garantia),
    } for cat, g in cats.items()), key=lambda x: (x["categoria"] == SIN_REFACCION, -x["ordenes"]))
    marca_categoria = sorted(({"marca": m, "categoria": cat, "ordenes": len(ids)} for (m, cat), ids in marca_cat.items() if cat != SIN_REFACCION),
                             key=lambda x: -x["ordenes"])[:30]
    top_refacciones = sorted(({"refaccion": n, "categoria": r["categoria"], "piezas": r["piezas"], "ordenes": len(r["ordenes"]), "importe": dinero(r["importe"])}
                              for n, r in refs.items()), key=lambda x: (-x["piezas"], -x["ordenes"]))[:20]

    # Por mes (órdenes e ingresos)
    meses = defaultdict(lambda: {"ordenes": 0, "ingresos": 0.0})
    for o in lista:
        if o.fecha_entrada_servicio:
            clave = o.fecha_entrada_servicio.strftime("%Y-%m")
            meses[clave]["ordenes"] += 1
            meses[clave]["ingresos"] += total_orden[o.id_servicio]
    por_mes = [{"mes": k, "etiqueta": f"{MESES[int(k[5:]) - 1]} {k[:4]}", "ordenes": g["ordenes"], "ingresos": dinero(g["ingresos"])}
               for k, g in sorted(meses.items())]

    ingresos = sum(total_orden.values())
    kms = [k for k in (_numero(o.km_llegada) for o in lista) if k and k > 0]
    return {
        "montos": montos,
        "kpis": {
            "ordenes": len(lista),
            "vehiculos": len(ids_veh),
            "clientes": len({o.id_cliente for o in lista if o.id_cliente}),
            "ingresos": dinero(ingresos),
            "mano_obra": dinero(mano_obra),
            "refacciones": dinero(refacciones_total),
            "ticket_promedio": dinero(ingresos / len(lista)) if lista else None,
            "dias_promedio": _prom([dias(o) for o in lista]),
            "garantias": sum(1 for o in lista if o.es_garantia),
            "km_promedio": int(_prom(kms) or 0) or None,
        },
        "por_mes": por_mes,
        "vehiculos": {"por_marca": por_marca, "por_anio": por_anio, "top": top},
        "refacciones": {"por_categoria": por_categoria, "marca_categoria": marca_categoria, "top": top_refacciones},
        "categorias": categorias,
    }
