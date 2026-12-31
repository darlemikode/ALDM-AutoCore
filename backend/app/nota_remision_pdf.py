"""
Nota de remisión — el documento que se entrega al cliente cuando recoge su
vehículo. Distinto del recibo de pago (`recibo_pdf.py`): aquí lo importante
es dejar constancia de qué se le hizo al vehículo, en qué kilometraje entró,
el diagnóstico y la conformidad del cliente al recibirlo. También incluye el
total, para no obligar a manejar dos papeles.
"""


from .schemas import ServicioCostos


def generar_nota_remision_pdf(servicio, costos: ServicioCostos, taller=None, inspeccion=None) -> bytes:
    # Diseño vigente: nota_elegante.py (vía pdf_nota.generar_nota_remision)
    from .pdf_nota import generar_nota_remision
    return generar_nota_remision(servicio, costos, taller, inspeccion)

