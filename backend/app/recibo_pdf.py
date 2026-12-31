"""Recibo de la orden de servicio y cotización en PDF.

Import perezoso desde el router (`from ..recibo_pdf import ...` dentro de la
función) para que reportlab solo se cargue si de verdad se pide un recibo.
El diseño (encabezado, tablas, totales) vive en pdf_diseno.py y es el mismo
para recibo, nota de remisión, cotización y factura.
"""

from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, Spacer

from .pdf_diseno import (
    ACCENT_SOFT, E, caja_texto, dos_columnas, tarjeta,
)
from .schemas import ServicioCostos

ANCHO = 183.9 * mm  # carta menos márgenes laterales


def nombre_refaccion(d) -> str | None:
    if getattr(d, "inventario_refaccion", None) and d.inventario_refaccion.refaccion:
        return d.inventario_refaccion.refaccion.nombre_refaccion
    if getattr(d, "refaccion", None):
        return d.refaccion.nombre_refaccion
    return None


def categoria_refaccion(d) -> str | None:
    if getattr(d, "inventario_refaccion", None) and d.inventario_refaccion.refaccion:
        return d.inventario_refaccion.refaccion.categoria
    if getattr(d, "refaccion", None):
        return d.refaccion.categoria
    return None


def descripcion_vehiculo(v) -> str:
    if not v:
        return "—"
    partes = [
        getattr(v.marca, "nombre_marca", None) if v.marca else None,
        getattr(v.modelo, "nombre_modelo", None) if v.modelo else None,
        v.id_year_vehiculo,
    ]
    return " ".join(filter(None, partes)) or "—"


def bloques_cliente_vehiculo(servicio, extra_vehiculo=(), con_comentario=False):
    """Tarjetas Cliente | Vehículo del mismo tamaño, compartidas por recibo y nota de remisión."""
    c, v = servicio.cliente, servicio.vehiculo
    nombre = " ".join(filter(None, [c.nombre_cliente, c.paterno_cliente, c.materno_cliente])) if c else "—"
    ancho_tarjeta = (ANCHO - 5 * mm) / 2
    alto_fila = 12.5 * mm
    cliente = tarjeta([
        ("Nombre", nombre),
        ("Teléfono", (c.telefono1 if c else None) or "—"),
        ("Correo", (c.correo_cliente if c else None) or "—"),
    ], ancho_tarjeta, columnas=1, alto_fila=alto_fila)
    vehiculo = tarjeta([
        ("Vehículo", descripcion_vehiculo(v)),
        ("Placas", (v.placas_vehiculo if v else None) or "—"),
        ("Color", (v.color.nombre_color if v and v.color else None) or "—"),
        ("VIN", (v.numserie_vehiculo if v else None) or "—"),
        ("Km de llegada", servicio.km_llegada or "—"),
        ("Km próximo servicio", servicio.km_proximo_servicio or "—"),
    ], ancho_tarjeta, columnas=2, alto_fila=alto_fila)
    encabezados = dos_columnas(
        Paragraph("CLIENTE", E["etiqueta"]), Paragraph("VEHÍCULO", E["etiqueta"]), ANCHO,
    )
    bloques = [encabezados, Spacer(1, 1.5 * mm), dos_columnas(cliente, vehiculo, ANCHO)]
    if con_comentario:
        bloques += [
            Spacer(1, 4 * mm), Paragraph("COMENTARIO", E["etiqueta"]), Spacer(1, 1.5 * mm),
            caja_texto(servicio.comentarios_finales or "Sin comentarios.", ANCHO),
        ]
    return bloques


def generar_recibo_pdf(servicio, costos: ServicioCostos, taller=None, inspeccion=None) -> bytes:
    # Diseño con barra lateral (taller, cliente y vehículo a la izquierda; conceptos a la derecha)
    from .pdf_nota import generar_recibo
    return generar_recibo(servicio, costos, taller, inspeccion)



def generar_cotizacion_pdf(cotizacion, costos, taller=None) -> bytes:
    from .pdf_nota import generar_cotizacion
    return generar_cotizacion(cotizacion, costos, taller)



__all__ = ["generar_recibo_pdf", "generar_cotizacion_pdf", "nombre_refaccion", "descripcion_vehiculo", "bloques_cliente_vehiculo", "ACCENT_SOFT"]
