import { contiene, norm } from "../lib/texto";
import SelectorFecha from "../components/SelectorFecha";
import { useCallback, useEffect, useRef, useState } from "react";
import { marcarCampo } from "../validacion";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, getToken } from "../api";
import FormModal from "../components/FormModal";
import FiltroChips from "../components/FiltroChips";
import ModalPortal from "../components/ModalPortal";
import FotoGaleria from "../components/FotoGaleria";
import EstatusLateral from "../components/EstatusLateral";
import ChatOrden from "../components/ChatOrden";
import InspeccionForm from "../components/InspeccionForm";
import FinalizarOrdenModal from "../components/FinalizarOrdenModal";
import SeguimientoOrdenModal from "../components/SeguimientoOrdenModal";
import DomicilioOrdenModal from "../components/DomicilioOrdenModal";
import RecepcionAutoModal from "../components/RecepcionAutoModal";
import SelectorZonaRefacciones from "../components/SelectorZonaRefacciones";
import { zonasRefaccion } from "../components/zonasRefaccion";
import { useUI } from "../context/UIContext";
import { useAuth } from "../context/AuthContext";
import IconoModulo from "../components/IconoModulo";
import ElegirClienteVehiculo from "../components/ElegirClienteVehiculo";
import { Icono, IconoAuto } from "../components/Icono";

import { Skeleton } from "../components/Skeleton";
// Un renglón es «mano de obra» cuando solo lleva importe de mano de obra (sin refacción ni precio de refacción).
const esManoObra = (d) => (d.costo_mano_obra || 0) > 0 && !d.id_refaccion && !d.id_inventario_refaccion && !((d.costo_refaccion || 0) > 0);

function BloqueNota({ icono, titulo, acento, accion, children }) {
  return (
    <div className={`nota-bloque ${acento ? `acento-${acento}` : ""}`}>
      <div className="nota-bloque-header">
        <span className="icono"><IconoAuto valor={icono} size={18} /></span>
        <h2>{titulo}</h2>
        {accion}
      </div>
      <div className="nota-bloque-body">{children}</div>
    </div>
  );
}

export default function ServicioDetalle() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { confirmDialog, notify } = useUI();
  const [cambioFecha, setCambioFecha] = useState(null); // { campo, valor, motivo }
  const { hasPermission, estadoSuscripcion } = useAuth();
  // Arranque no incluye Empleados: no se muestra «Empleado responsable»
  const tieneModuloEmpleados = !estadoSuscripcion?.modulos || estadoSuscripcion.modulos.includes("empleados");
  const tieneMod = (m) => !estadoSuscripcion?.modulos || estadoSuscripcion.modulos.includes(m);
  const [servicio, setServicio] = useState(null);
  const [comentariosFinales, setComentariosFinales] = useState("");
  const [guardandoComentarios, setGuardandoComentarios] = useState(false);
  const [comentariosGuardados, setComentariosGuardados] = useState("");
  const [tipos, setTipos] = useState([]);
  const [refacciones, setRefacciones] = useState([]);
  const [inventarioVehiculo, setInventarioVehiculo] = useState([]); // filas de InventarioRefaccion que coinciden con marca+modelo de ESTE vehículo
  const [categoriasRefaccion, setCategoriasRefaccion] = useState([]);
  const [etapas, setEtapas] = useState([]);
  const [empleados, setEmpleados] = useState([]);
  const [comisiones, setComisiones] = useState([]);
  const [facturaOrden, setFacturaOrden] = useState(null); // factura vigente de esta orden, si existe
  const [reclamaciones, setReclamaciones] = useState([]);
  const [inspeccionActual, setInspeccionActual] = useState(null);
  const [mostrandoInspeccion, setMostrandoInspeccion] = useState(false);
  const focoPendiente = useRef(null); // { id, campo } del campo de la tabla de refacciones que debe quedar enfocado tras recargar

  // Enter en la tabla de refacciones: guarda (el blur ya lo hace) y salta al siguiente campo.
  // Cantidad → su precio si está vacío o en 0; si ya tiene precio → cantidad de la siguiente fila.
  function irSiguienteRefaccion(e, campo) {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const todos = [...document.querySelectorAll(".tabla-refacciones input[data-campo]")];
    const i = todos.indexOf(e.currentTarget);
    if (i < 0) return;
    let destino;
    if (campo === "c") {
      const precio = todos[i + 1];
      destino = precio && !(Number(precio.value) > 0) ? precio : todos[i + 2];
    } else {
      destino = todos[i + 1];
    }
    if (destino) {
      focoPendiente.current = { id: destino.dataset.det, campo: destino.dataset.campo };
      destino.focus();
      destino.select?.();
    } else {
      e.currentTarget.blur();
    }
  }

  // Antes de generar la nota, finalizar, enviar por WhatsApp o abrir la
  // vista previa: si alguna refacción quedó con precio en $0, no se deja
  // continuar — se posiciona el cursor en esa celda para capturarlo primero.
  function bloquearPorRefaccionSinPrecio() {
    const sinPrecio = (servicio.detalles || []).find((d) => !esManoObra(d) && !((d.costo_refaccion || 0) > 0));
    if (!sinPrecio) return false;
    notify(`«${sinPrecio.descripcion || "Una refacción"}» no tiene precio capturado. Captúralo para continuar.`, "error");
    const el = document.querySelector(`.tabla-refacciones input[data-det="${sinPrecio.id_servicio_detalle}"][data-campo="u"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus();
      el.select?.();
    }
    return true;
  }

  // Tras guardar, la tabla se vuelve a dibujar: se devuelve el cursor al campo al que se saltó
  useEffect(() => {
    const f = focoPendiente.current;
    if (!f) return;
    const el = document.querySelector(`.tabla-refacciones input[data-det="${f.id}"][data-campo="${f.campo}"]`);
    if (el && document.activeElement !== el) { el.focus(); el.select?.(); }
    focoPendiente.current = null;
  }, [servicio]);

  const [addingDetalle, setAddingDetalle] = useState(false);
  const [addingManoObra, setAddingManoObra] = useState(false);
  const [creandoRefaccion, setCreandoRefaccion] = useState(null); // {} para abrir el form de "Nueva refacción" (acceso rápido desde Agregar refacciones)
  const [modoMultiple, setModoMultiple] = useState(false);
  const [seleccionMultiple, setSeleccionMultiple] = useState({});
  const [renombrando, setRenombrando] = useState(null); // { id, texto } edición rápida del nombre en el catálogo
  const [filtroCategoriaMulti, setFiltroCategoriaMulti] = useState([]);
  const [busquedaMulti, setBusquedaMulti] = useState("");
  const [verAutoRef, setVerAutoRef] = useState(false); // elegir refacciones tocando el auto
  const [zonaRef, setZonaRef] = useState(null); // zona del auto elegida (clave | "otras" | null)
  const [guardandoMultiple, setGuardandoMultiple] = useState(false);
  const [addingAbono, setAddingAbono] = useState(false);
  const [descargando, setDescargando] = useState(false);
  const [modalCierre, setModalCierre] = useState(false);
  const [verSeguimiento, setVerSeguimiento] = useState(false);
  const [verDomicilio, setVerDomicilio] = useState(false);
  const [domicilio, setDomicilio] = useState(null);
  const [verRecepcion, setVerRecepcion] = useState(false);
  const [textoConfirmar, setTextoConfirmar] = useState("");
  const [cerrando, setCerrando] = useState(false);
  const [chatAbierto, setChatAbierto] = useState(false);
  const [estatusAbierto, setEstatusAbierto] = useState(false);
  const [fotoVehiculo, setFotoVehiculo] = useState(null);
  const [datosTaller, setDatosTaller] = useState(null);
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState(null);
  const [pdfTipo, setPdfTipo] = useState("recibo");
  const [searchParams, setSearchParams] = useSearchParams();
  const [eligiendoCV, setEligiendoCV] = useState(false);
  const [editandoNombre, setEditandoNombre] = useState(false);
  const [fichaTab, setFichaTab] = useState(null); // detalle desplegado bajo el encabezado: "cliente" | "vehiculo" | "taller" | null
  const [nombreTemp, setNombreTemp] = useState("");
  const [subiendoFotoVeh, setSubiendoFotoVeh] = useState(false);
  const [verFotoVeh, setVerFotoVeh] = useState(false); // visualizador interno de la foto del vehículo
  const [detalleCostosAbierto, setDetalleCostosAbierto] = useState(false); // la barra de saldo se expande al llegar al final de la orden
  const finOrdenRef = useRef(null);
  const inputFotoVehRef = useRef(null);
  // Arrastrar y soltar una fila de la tabla de refacciones para cambiar su
  // posición — se mantiene presionado el clic sobre la fila y se suelta
  // sobre el lugar deseado.
  const dragDetalleRef = useRef(null);
  const [sobreDetalleIdx, setSobreDetalleIdx] = useState(null);

  async function cambiarFotoVehiculo(e) {
    const archivo = e.target.files?.[0];
    e.target.value = "";
    if (!archivo || !servicio?.id_vehiculo) return;
    const formData = new FormData();
    formData.append("entidad_tipo", "vehiculo");
    formData.append("entidad_id", servicio.id_vehiculo);
    formData.append("archivo", archivo);
    setSubiendoFotoVeh(true);
    try {
      const nueva = await api.postForm("/fotos/", formData);
      setFotoVehiculo(nueva);
      notify("Foto del vehículo actualizada.", "success");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setSubiendoFotoVeh(false);
    }
  }

  // Orden recién abierta (sin cliente o sin vehículo): se pide de inmediato
  useEffect(() => {
    // Al cambiar de orden (ej. "Ir a la orden" desde un aviso) el selector se cierra si la nueva ya está completa
    setEligiendoCV(!!(servicio && servicio.status === "abierto" && (!servicio.id_cliente || !servicio.id_vehiculo) && hasPermission("servicios.editar")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servicio?.id_servicio]);

  async function eliminarBorrador() {
    const ok = await confirmDialog(`¿Eliminar la orden #${servicio.id_servicio}? Aún no tiene vehículo ni movimientos, así que se borra por completo.`, { danger: true, confirmar: "Sí, eliminar" });
    if (!ok) return;
    try {
      await api.del(`/servicios/${servicio.id_servicio}`);
      notify("Orden eliminada.", "success");
      navigate("/servicios", { replace: true });
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function guardarClienteVehiculo(datos) {
    try {
      // Orden nueva: si ese mismo cliente con ese mismo vehículo ya tiene una
      // orden abierta, se va a esa (y se descarta esta, si sigue vacía).
      if (!servicio.id_cliente && datos.id_cliente && datos.id_vehiculo) {
        const abiertas = await api.get(`/servicios/?status=abierto&id_cliente=${datos.id_cliente}`);
        const igual = (abiertas || []).find((o) => o.id_servicio !== servicio.id_servicio
          && Number(o.id_cliente) === Number(datos.id_cliente) && Number(o.id_vehiculo) === Number(datos.id_vehiculo));
        if (igual) {
          if (!(servicio.detalles || []).length && !(servicio.abonos || []).length && hasPermission("servicios.eliminar")) {
            await api.del(`/servicios/${servicio.id_servicio}`).catch(() => {});
          }
          setEligiendoCV(false);
          notify(`Ese cliente y vehículo ya tienen la orden #${igual.id_servicio} abierta — te llevo a ella.`, "info");
          navigate(`/servicios/${igual.id_servicio}`, { replace: true });
          return;
        }
      }
      const actualizado = await api.put(`/servicios/${id}`, datos);
      setServicio(actualizado);
      setEligiendoCV(false);
      load();
      notify("Cliente y vehículo guardados en la orden.", "success");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  // Servicio a domicilio: estado de la visita (dirección, código, inicio)
  const modDomicilio = tieneMod("servicio_domicilio"); // módulo del paquete
  const cargarDomicilio = useCallback(() => {
    if (!id || !modDomicilio) return;
    api.get(`/servicio-domicilio/${id}`).then(setDomicilio).catch(() => setDomicilio(null));
  }, [id, modDomicilio]);
  useEffect(() => { cargarDomicilio(); }, [cargarDomicilio]);
  useEffect(() => {
    if (servicio && searchParams.get("domicilio") === "1" && servicio.status === "abierto" && hasPermission("servicios.editar")) {
      setVerDomicilio(true);
      const p = new URLSearchParams(searchParams);
      p.delete("domicilio");
      setSearchParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servicio?.id_servicio]);

  // Viniendo de "Nueva orden": abre directo el alta de refacciones
  useEffect(() => {
    if (servicio && searchParams.get("agregar") === "1" && servicio.status === "abierto" && hasPermission("servicios.editar")) {
      setAddingDetalle(true);
      const p = new URLSearchParams(searchParams);
      p.delete("agregar");
      setSearchParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servicio?.id_servicio]);

  // La barra de saldo pendiente se expande con el detalle completo
  // (subtotal/IVA/total/saldo) solo cuando se llega al final de la orden;
  // mientras tanto queda atenuada, nada más mostrando el saldo.
  useEffect(() => {
    const el = finOrdenRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(([entry]) => setDetalleCostosAbierto(entry.isIntersecting), { threshold: 0.01 });
    obs.observe(el);
    return () => obs.disconnect();
  }, [servicio?.id_servicio]);

  // Catálogos para capturar los datos del vehículo directo en la orden
  const [catVeh, setCatVeh] = useState(null);
  const puedeEditarVeh = !!servicio?.vehiculo && !!servicio && servicio.status === "abierto" && hasPermission("servicios.editar");
  useEffect(() => {
    if (!puedeEditarVeh || catVeh) return;
    Promise.all([api.get("/vehiculos-marcas/"), api.get("/vehiculos-modelos/"), api.get("/colores-vehiculos/")])
      .then(([marcas, modelos, colores]) => setCatVeh({ marcas, modelos, colores }))
      .catch(() => {});
  }, [puedeEditarVeh]); // eslint-disable-line react-hooks/exhaustive-deps

  // Guarda un dato del vehículo (o del km de la orden) en cuanto se captura
  async function guardarCampoVehiculo(cambios) {
    const veh = servicio.vehiculo;
    const clavesVeh = ["id_marca_vehiculo", "id_modelo_vehiculo", "id_color", "placas_vehiculo", "numserie_vehiculo"];
    const clavesOrden = ["km_llegada", "km_salida", "km_proximo_servicio"];
    try {
      if (clavesVeh.some((k) => k in cambios)) {
        await api.put(`/vehiculos/${veh.id_vehiculo}`, {
          id_cliente: veh.id_cliente, id_marca_vehiculo: veh.id_marca_vehiculo ?? null, id_modelo_vehiculo: veh.id_modelo_vehiculo ?? null,
          id_color: veh.id_color ?? null, placas_vehiculo: veh.placas_vehiculo || null, numserie_vehiculo: veh.numserie_vehiculo || null,
          cilindraje_vehiculo: veh.cilindraje_vehiculo ?? null, id_year_vehiculo: veh.id_year_vehiculo ?? null, km_vehiculo: veh.km_vehiculo ?? null,
          comentarios: veh.comentarios ?? null, estado_vehiculo: veh.estado_vehiculo || "activo",
          ...Object.fromEntries(clavesVeh.filter((k) => k in cambios).map((k) => [k, cambios[k] === "" ? null : cambios[k]])),
        });
      }
      if (clavesOrden.some((k) => k in cambios)) {
        await api.put(`/servicios/${servicio.id_servicio}`, Object.fromEntries(clavesOrden.filter((k) => k in cambios).map((k) => [k, cambios[k] || null])));
      }
      notify("Cambios guardados.", "success");
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function load() {
    // Peticiones independientes en paralelo: la inspección no espera a la orden
    const pInspecciones = api.get(`/inspecciones/?id_servicio=${id}`);
    const s = await api.get(`/servicios/${id}`);
    setServicio(s);
    setComentariosFinales(s.comentarios_finales || "");
    setComentariosGuardados(s.comentarios_finales || "");
    if (!s.es_garantia) {
      api.get(`/servicios/${id}/reclamaciones`).then(setReclamaciones);
    } else {
      setReclamaciones([]);
    }
    const inspecciones = await pInspecciones;
    setInspeccionActual(inspecciones[0] || null);
    if (s.vehiculo?.id_marca_vehiculo) {
      // Solo las filas de inventario que tengan, entre sus compatibilidades,
      // una que coincida EXACTO con la marca+modelo de este vehículo — es
      // lo mismo que valida el backend al descontar, así la tarjeta nunca
      // promete algo que luego no se pueda aplicar.
      api.get("/inventario-refacciones/").then((todas) => {
        setInventarioVehiculo(todas.filter((r) =>
          (r.compatibilidades || []).some((c) =>
            c.id_marca_vehiculo === s.vehiculo.id_marca_vehiculo && c.id_modelo_vehiculo === s.vehiculo.id_modelo_vehiculo
          )
        ));
      }).catch(() => setInventarioVehiculo([]));
    }
    if (s.id_vehiculo) {
      api.get(`/fotos/?entidad_tipo=vehiculo&entidad_id=${s.id_vehiculo}`)
        .then((fotos) => setFotoVehiculo(fotos[0] || null))
        .catch(() => setFotoVehiculo(null));
    }
  }

  useEffect(() => {
    load();
    api.get("/tipos-servicio/").then(setTipos);
    api.get("/refacciones/").then(setRefacciones);
    api.get("/refacciones-categorias/").then(setCategoriasRefaccion).catch(() => setCategoriasRefaccion([]));
    api.get("/servicios/etapas-disponibles").then(setEtapas);
    api.get("/empleados/").then(setEmpleados).catch(() => setEmpleados([]));
    api.get("/comisiones/").then(setComisiones).catch(() => setComisiones([]));
    api.get("/configuracion-taller/").then(setDatosTaller).catch(() => setDatosTaller(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!hasPermission("facturacion.ver")) return;
    api.get(`/facturacion/facturas?id_servicio=${id}`)
      .then((lista) => setFacturaOrden(lista.find((f) => f.estado !== "cancelada") || null))
      .catch(() => setFacturaOrden(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Guardado automático: 1 segundo después de dejar de escribir
  useEffect(() => {
    if (!servicio || comentariosFinales === comentariosGuardados) return undefined;
    const t = setTimeout(async () => {
      setGuardandoComentarios(true);
      try {
        await api.put(`/servicios/${id}`, { comentarios_finales: comentariosFinales });
        setComentariosGuardados(comentariosFinales);
      } catch (err) {
        notify(err.message, "error");
      } finally {
        setGuardandoComentarios(false);
      }
    }, 1000);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comentariosFinales, comentariosGuardados, servicio]);

  if (!servicio) return <Skeleton filas={5} bloques />;

  const fmt = (n) => `$${(n ?? 0).toLocaleString("es-MX", { minimumFractionDigits: 2 })}`;
  const abierta = servicio.status === "abierto";
  const puedeEditarOrden = hasPermission("servicios.editar");
  const detallesRef = servicio.detalles.filter((d) => !esManoObra(d));
  const detallesMO = servicio.detalles.filter(esManoObra);

  async function handleAddDetalle(values) {
    try {
      // Si se eligió una refacción del catálogo y no se escribió a mano la
      // descripción o el costo, se toman directo de ahí — así la refacción
      // queda editable pero ya viene precargado con lo que se capturó en
      // el catálogo de refacciones, sin tener que volver a escribirlo.
      const refaccionElegida = values.id_refaccion ? refacciones.find((r) => r.id_refaccion === Number(values.id_refaccion)) : null;
      const actualizado = await api.post(`/servicios/${id}/detalles`, {
        ...values,
        id_tipo_servicio: values.id_tipo_servicio || null,
        id_refaccion: values.id_refaccion || null,
        descripcion: values.descripcion?.trim() || refaccionElegida?.nombre_refaccion || null,
        cantidad: Number(values.cantidad || 1),
        costo_mano_obra: Number(values.costo_mano_obra || 0),
        costo_refaccion: Number(values.costo_refaccion) || (refaccionElegida?.preciocliente_refaccion || refaccionElegida?.preciopropio_refaccion || 0),
        costo_extra: Number(values.costo_extra || 0),
      });
      setAddingDetalle(false);
      if (actualizado.alertas_stock?.length > 0) {
        actualizado.alertas_stock.forEach((a) => {
          notify(
            `${a.nivel === "critico" ? " Stock crítico" : " Stock bajo"}: "${a.nombre_refaccion}" — quedan ${a.cantidad_actual}`,
            a.nivel === "critico" ? "error" : "info"
          );
        });
      }
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleAddManoObra(values) {
    const cantidad = Math.max(Number(values.cantidad) || 1, 1);
    const unitario = Number(values.precio_unitario) || 0;
    if (!(unitario > 0)) { notify("Captura un precio mayor a cero.", "error"); return; }
    try {
      await api.post(`/servicios/${id}/detalles`, {
        descripcion: (values.descripcion || "").trim() || "Mano de obra",
        cantidad,
        costo_mano_obra: Math.round(unitario * cantidad * 100) / 100,
        costo_refaccion: 0,
        costo_extra: 0,
      });
      setAddingManoObra(false);
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function guardarManoObra(d, { cantidad, unitario }) {
    if (!(unitario > 0)) { notify("El precio debe ser mayor a cero. Para quitarla usa el botón de eliminar.", "error"); load(); return; }
    handleUpdateDetalle(d.id_servicio_detalle, { cantidad, costo_mano_obra: Math.round(unitario * cantidad * 100) / 100 });
  }

  function alternarSeleccionMultiple(idRefaccion, marcada) {
    setSeleccionMultiple((prev) => {
      const copia = { ...prev };
      if (marcada) copia[idRefaccion] = { cantidad: prev[idRefaccion]?.cantidad || 1 };
      else delete copia[idRefaccion];
      return copia;
    });
  }

  function cambiarCantidadMultiple(idRefaccion, cantidad) {
    setSeleccionMultiple((prev) => ({ ...prev, [idRefaccion]: { cantidad: Math.max(1, Number(cantidad) || 1) } }));
  }

  // Núcleo compartido: valida inventario y guarda un conjunto de
  // refacciones { idStr: { cantidad } }. Lo usan tanto el guardado por
  // lotes (checkbox + botón) como el acceso rápido (un clic en "+").
  async function guardarRefacciones(seleccion) {
    const idsSeleccionados = Object.keys(seleccion);
    if (idsSeleccionados.length === 0) return false;
    // El descuento de inventario SOLO aplica cuando hay una fila de
    // InventarioRefaccion que coincide exacto con la marca+modelo de este
    // vehículo — si no coincide, no se descuenta nada de ningún lado
    // (antes se descontaba del stock plano como respaldo silencioso; ya
    // no). Aquí se separan cuáles sí tienen esa coincidencia y cuáles no,
    // para avisar antes de guardar.
    const sinInventario = [];
    for (const idStr of idsSeleccionados) {
      const refaccion = refacciones.find((r) => r.id_refaccion === Number(idStr));
      const inv = inventarioVehiculo.find((i) => i.id_refaccion === Number(idStr));
      const cantidadPedida = seleccion[idStr].cantidad;
      if (inv) {
        if (inv.cantidad < cantidadPedida) {
          notify(`Sin stock suficiente de "${refaccion?.nombre_refaccion}" (disponible: ${inv.cantidad}, pedido: ${cantidadPedida}).`, "error");
          return false;
        }
      } else {
        sinInventario.push(refaccion?.nombre_refaccion || "una refacción");
      }
    }
    if (sinInventario.length > 0) {
      const ok = await confirmDialog(
        `${sinInventario.join(", ")} no ${sinInventario.length > 1 ? "tienen" : "tiene"} inventario registrado para ${servicio.vehiculo?.marca?.nombre_marca} ${servicio.vehiculo?.modelo?.nombre_modelo} — se agregará a la orden, pero no se descontará de ningún inventario. ¿Continuar?`,
        { title: "Refacción sin inventario", recordar: "sin_inventario_orden", confirmar: "Sí, agregar" }
      );
      if (!ok) return false;
    }
    try {
      // Una tras otra (no en paralelo) para que el descuento de inventario
      // de cada una quede reflejado antes de validar/aplicar la siguiente.
      for (const idStr of idsSeleccionados) {
        const refaccion = refacciones.find((r) => r.id_refaccion === Number(idStr));
        const inv = inventarioVehiculo.find((i) => i.id_refaccion === Number(idStr));
        const precio = (inv ? inv.preciocliente : refaccion?.preciocliente_refaccion) || (inv ? inv.preciopropio : refaccion?.preciopropio_refaccion) || 0;
        await api.post(`/servicios/${id}/detalles`, {
          id_refaccion: Number(idStr),
          descripcion: refaccion?.nombre_refaccion || null,
          cantidad: seleccion[idStr].cantidad,
          costo_refaccion: (precio ?? 0) * seleccion[idStr].cantidad,
          costo_extra: 0,
        });
      }
      notify(`${idsSeleccionados.length} refacción(es) agregadas a la orden.`, "success");
      return true;
    } catch (err) {
      notify(err.message, "error");
      return false;
    }
  }

  async function guardarSeleccionMultiple() {
    const idsSeleccionados = Object.keys(seleccionMultiple);
    if (idsSeleccionados.length === 0) {
      notify("Elige al menos una refacción para agregar.", "error");
      return;
    }
    setGuardandoMultiple(true);
    try {
      const ok = await guardarRefacciones(seleccionMultiple);
      if (ok) {
        setAddingDetalle(false);
        setSeleccionMultiple({});
        setBusquedaMulti("");
        setFiltroCategoriaMulti([]);
        await load();
      }
    } finally {
      setGuardandoMultiple(false);
    }
  }

  // Acceso rápido: un clic en "+" agrega esa única refacción (cantidad 1)
  // y cierra el modal de inmediato, sin pasar por el flujo de selección
  // múltiple ni por el botón de abajo.
  async function agregarRapido(r) {
    setGuardandoMultiple(true);
    try {
      const ok = await guardarRefacciones({ [r.id_refaccion]: { cantidad: 1 } });
      if (ok) {
        setAddingDetalle(false);
        setSeleccionMultiple({});
        setBusquedaMulti("");
        setFiltroCategoriaMulti([]);
        await load();
      }
    } finally {
      setGuardandoMultiple(false);
    }
  }

  // Campos del form de "Nueva refacción" (acceso rápido desde Agregar refacciones):
  // mismo patrón que la página de Refacciones — nombre + categoría (con opción de crearla al vuelo).
  function fieldsNuevaRefaccion() {
    return [
      { name: "nombre_refaccion", label: "Nombre", required: true, full: true, grupo: "general" },
      {
        name: "__id_categoria", label: "Categoría", type: "select", required: true, grupo: "general", full: true, grande: true,
        options: categoriasRefaccion.map((c) => ({ value: c.id_categoria_refaccion, label: c.nombre_categoria })),
        creatable: hasPermission("catalogos.crear")
          ? {
              endpoint: "/refacciones-categorias/", createField: "nombre_categoria", idField: "id_categoria_refaccion", label: "categoría",
              onCreated: (nueva) => setCategoriasRefaccion((prev) => [...prev, nueva]),
            }
          : null,
      },
    ];
  }

  // Crea la refacción en el catálogo y, en vez de cerrar todo, la deja
  // autoseleccionada en el modal de "Agregar refacciones" para poder
  // seguir eligiendo más sin perder el progreso.
  async function handleCrearRefaccion(values) {
    const norm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
    const nombreCat = values.__id_categoria ? categoriasRefaccion.find((c) => c.id_categoria_refaccion === Number(values.__id_categoria))?.nombre_categoria || null : null;
    const yaExiste = refacciones.some((r) => norm(r.categoria) === norm(nombreCat) && norm(r.nombre_refaccion) === norm(values.nombre_refaccion));
    if (yaExiste) throw new Error(`"${values.nombre_refaccion}" ya existe${nombreCat ? ` en ${nombreCat}` : ""}.`);
    const nueva = await api.post("/refacciones/", { nombre_refaccion: values.nombre_refaccion, categoria: nombreCat });
    setRefacciones((prev) => [...prev, nueva]);
    setSeleccionMultiple((prev) => ({ ...prev, [nueva.id_refaccion]: { cantidad: 1 } }));
    setCreandoRefaccion(null);
    notify(`"${nueva.nombre_refaccion}" se creó y quedó seleccionada — ajusta cantidad y precio o sigue agregando.`, "success");
  }

  // Cambia solo el nombre de la refacción en el catálogo (el API pide la refacción completa)
  async function guardarNombreRefaccion() {
    if (!renombrando) return;
    const r = refacciones.find((x) => x.id_refaccion === renombrando.id);
    const nombre = renombrando.texto.trim();
    setRenombrando(null);
    if (!r || !nombre || nombre === r.nombre_refaccion) return;
    try {
      const nueva = await api.put(`/refacciones/${r.id_refaccion}`, {
        id_marca_refaccion: r.id_marca_refaccion, id_proveedor: r.id_proveedor, nombre_refaccion: nombre,
        numero_refaccion: r.numero_refaccion, categoria: r.categoria, subcategoria: r.subcategoria,
        preciopropio_refaccion: r.preciopropio_refaccion, preciocliente_refaccion: r.preciocliente_refaccion,
        cantidad_refaccion: r.cantidad_refaccion, umbral_naranja: r.umbral_naranja, umbral_rojo: r.umbral_rojo,
        posicion: r.posicion, id_marca_vehiculo_compatible: r.id_marca_vehiculo_compatible,
        id_modelo_vehiculo_compatible: r.id_modelo_vehiculo_compatible, sku_interno: r.sku_interno,
        codigo_barras: r.codigo_barras, ubicacion_fisica: r.ubicacion_fisica, zona_abc: r.zona_abc,
        proveedores_ids: (r.proveedores_ids || []).filter((x) => x !== r.id_proveedor),
      });
      setRefacciones((prev) => prev.map((x) => (x.id_refaccion === r.id_refaccion ? { ...x, ...nueva } : x)));
      notify("Nombre actualizado.", "success");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleUpdateDetalle(detalleId, cambios) {
    try {
      const actualizado = await api.put(`/servicios/${id}/detalles/${detalleId}`, cambios);
      setServicio(actualizado);
    } catch (err) {
      notify(err.message, "error");
      load(); // si falló, se recarga para no dejar el número editado a medias en pantalla
    }
  }

  // `grupo` es la lista que se está reordenando (refacciones o mano de obra); las refacciones
  // quedan siempre antes que la mano de obra al renumerar.
  async function reordenarDetalles(idxDesde, idxHasta, grupo) {
    if (idxDesde === idxHasta) return;
    const lista = [...grupo];
    const [movido] = lista.splice(idxDesde, 1);
    lista.splice(idxHasta, 0, movido);
    const otras = servicio.detalles.filter((d) => !grupo.includes(d));
    const completa = grupo === detallesMO ? [...otras, ...lista] : [...lista, ...otras];
    setServicio((s) => ({ ...s, detalles: completa }));
    try {
      await Promise.all(completa.map((d, i) => (d.orden === i ? null : api.put(`/servicios/${id}/detalles/${d.id_servicio_detalle}`, { orden: i }))));
    } catch (err) {
      notify(err.message, "error");
      load();
    }
  }

  async function borrarTodasRefacciones() {
    const refs = servicio.detalles.filter((d) => !esManoObra(d));
    const n = refs.length;
    const ok = await confirmDialog(`¿Borrar ${n === 1 ? "la refacción" : `las ${n} refacciones`} de esta orden? Las piezas que se descontaron regresan al inventario. Esta acción no se puede deshacer.`, { danger: true, confirmar: "Sí, borrar" });
    if (!ok) return;
    try {
      if (refs.length === servicio.detalles.length) {
        await api.del(`/servicios/${id}/detalles`);
      } else {
        // Hay mano de obra en la orden: se quitan solo las refacciones, una por una
        for (const d of refs) await api.del(`/servicios/${id}/detalles/${d.id_servicio_detalle}`);
      }
      notify("Listo: se quitaron todas las refacciones de la orden.", "success");
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleDeleteAbono(abonoId) {
    const ok = await confirmDialog("¿Borrar este abono? El saldo pendiente de la orden se volverá a calcular.", { danger: true, confirmar: "Sí, borrar" });
    if (!ok) return;
    try {
      const actualizado = await api.del(`/servicios/${id}/abonos/${abonoId}`);
      if (actualizado?.id_servicio) setServicio(actualizado); else load();
      notify("El abono se borró y el saldo se actualizó.", "success");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleDeleteDetalle(detalleId, manoObra = false) {
    const ok = await confirmDialog(manoObra ? "¿Quitar esta mano de obra de la orden?" : "¿Quitar esta refacción de la orden? Si estaba ligada al inventario, la pieza regresa al stock.", { danger: true, confirmar: "Sí, quitar" });
    if (!ok) return;
    try {
      await api.del(`/servicios/${id}/detalles/${detalleId}`);
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function handleAddAbono(values) {
    try {
      const monto = values.tipo_pago === "mixto"
        ? (Number(values.desglose_mixto_efectivo) || 0) + (Number(values.desglose_mixto_tarjeta) || 0)
        : Number(values.monto_abono);
      const actualizado = await api.post(`/servicios/${id}/abonos`, {
        monto_abono: monto,
        tipo_pago: values.tipo_pago || "efectivo",
        desglose_mixto_efectivo: values.tipo_pago === "mixto" ? Number(values.desglose_mixto_efectivo) || 0 : null,
        desglose_mixto_tarjeta: values.tipo_pago === "mixto" ? Number(values.desglose_mixto_tarjeta) || 0 : null,
        comentario: values.comentario || null,
      });
      setAddingAbono(false);
      const ultimo = actualizado.abonos[actualizado.abonos.length - 1];
      if (ultimo?.cambio > 0) notify(`Pago registrado. Cambio a devolver: ${fmt(ultimo.cambio)}.`, "success");
      load();
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function cambiarStatus(nuevo) {
    if (nuevo === "cancelado") {
      const ok = await confirmDialog("¿Cancelar esta orden de servicio? Si fue un error, podrás reabrirla más adelante.", { danger: true, confirmar: "Sí, cancelar" });
      if (!ok) return;
    }
    try {
      const actualizado = await api.put(`/servicios/${id}`, { status: nuevo });
      load();
      if (nuevo !== "abierto") notify("Se actualizó el estado de la orden.", "success");
      if (actualizado.alertas_stock?.length > 0) {
        actualizado.alertas_stock.forEach((a) => {
          const proveedorTexto = a.proveedor ? ` · Proveedor: ${a.proveedor.nombre}${a.proveedor.telefono ? " (" + a.proveedor.telefono + ")" : ""}` : "";
          notify(
            `${a.nivel === "critico" ? " Stock crítico" : " Stock bajo"}: "${a.nombre_refaccion}"${a.numero_refaccion ? " (" + a.numero_refaccion + ")" : ""} — quedan ${a.cantidad_actual}${proveedorTexto}`,
            a.nivel === "critico" ? "error" : "info"
          );
        });
      }
    } catch (err) {
      notify(err.message, "error");
    }
  }

  async function guardarNombreServicio(nuevo) {
    const limpio = (nuevo || "").trim();
    if (!limpio || limpio === servicio.nombre_servicio) { setEditandoNombre(false); return; }
    try {
      const actualizado = await api.put(`/servicios/${id}`, { nombre_servicio: limpio });
      setServicio(actualizado);
      notify("Se cambió el título de la orden.", "success");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setEditandoNombre(false);
    }
  }

  async function reasignarEmpleado(idEmpleado) {
    try {
      const actualizado = await api.put(`/servicios/${id}`, { id_empleado_responsable: idEmpleado ? Number(idEmpleado) : null });
      setServicio(actualizado);
      notify("Se cambió el responsable de la orden.", "success");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  // La base guarda UTC: se muestra la fecha en hora de México (UTC-6) para que coincida con el PDF
  const fechaLocal = (iso) => {
    if (!iso) return "";
    const d = new Date(new Date(/Z|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`).getTime() - 6 * 3600 * 1000);
    return d.toISOString().slice(0, 10);
  };

  // Cambiar una fecha a mano exige permiso y un motivo; queda en la bitácora de auditoría
  function cambiarFecha(campo, valor) {
    if (!hasPermission("servicios.editar_fechas")) { notify("Tu rol no puede cambiar las fechas de una orden. Pídele al administrador que lo haga.", "error"); return; }
    setCambioFecha({ campo, valor, motivo: "" });
  }
  async function confirmarCambioFecha(e) {
    e.preventDefault();
    const { campo, valor, motivo } = cambioFecha;
    if (motivo.trim().length < 5) { notify("Escribe el motivo del cambio (mínimo 5 caracteres).", "error"); return; }
    try {
      const actualizado = await api.put(`/servicios/${id}`, { [campo]: valor ? `${valor}T12:00:00` : null, motivo_cambio_fecha: motivo.trim() });
      setServicio(actualizado);
      setCambioFecha(null);
      notify("Se actualizó la fecha y quedó en la bitácora.", "success");
    } catch (err) {
      notify(err.message, "error");
    }
  }

  // Imprime la nota directo (sin descargar ni abrir pestañas)
  // formato: "carta" (hoja) o "ticket" (rollo térmico de 80 mm)
  async function imprimirNota(tipo = "remision", formato = "carta") {
    setDescargando(true);
    try {
      const base = tipo === "remision" ? `/api/servicios/${id}/nota-remision` : `/api/servicios/${id}/recibo`;
      const ruta = formato === "ticket" ? `${base}?formato=ticket` : base;
      const res = await fetch(ruta, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.detail || "No se pudo generar la nota.");
      }
      const url = URL.createObjectURL(await res.blob());
      const marco = document.createElement("iframe");
      marco.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      marco.src = url;
      marco.onload = () => {
        try { marco.contentWindow.focus(); marco.contentWindow.print(); } catch (e) { window.open(url, "_blank"); }
        setTimeout(() => { marco.remove(); URL.revokeObjectURL(url); }, 60000);
      };
      document.body.appendChild(marco);
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setDescargando(false);
    }
  }

  // WhatsApp al cliente: se genera el PDF de la nota y se manda como archivo con un texto corto.
  // En celular se abre el menú de compartir con el PDF ya adjunto; en computadora el PDF se descarga
  // y se abre WhatsApp Web con el chat del cliente y el texto listo para adjuntarlo.
  function marcarNotaDomicilio() {
    if (domicilio?.existe) api.post(`/servicio-domicilio/${servicio.id_servicio}/nota-enviada`).then(cargarDomicilio).catch(() => {});
  }

  async function enviarWhatsApp() {
    const digitos = String(servicio.cliente?.telefono1 || "").replace(/\D/g, "").slice(-10);
    if (digitos.length !== 10) {
      notify("El cliente no tiene un teléfono de 10 dígitos registrado. Corrígelo en su ficha para poder enviar el mensaje.", "error");
      return;
    }
    const tipo = "remision";
    const taller = datosTaller?.nombre_taller;
    const nombre = servicio.cliente?.nombre_cliente || "";
    const texto = (servicio.status === "cerrado"
      ? `Hola ${nombre}, te comparto tu nota. Ya puedes pasar por tu vehículo. ¡Gracias por tu confianza!`
      : `Hola ${nombre}, te comparto la nota de tu orden. Seguimos trabajando en tu vehículo y te avisamos cuando esté listo. ¡Gracias por tu confianza!`)
      + (taller ? `\n— ${taller}` : "");
    setDescargando(true);
    try {
      const ruta = tipo === "remision" ? `/api/servicios/${id}/nota-remision` : `/api/servicios/${id}/recibo`;
      const res = await fetch(ruta, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.detail || "No se pudo generar la nota.");
      }
      const blob = await res.blob();
      const archivo = new File([blob], nombrePdf(tipo), { type: "application/pdf" });
      const esMovil = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
      if (esMovil && navigator.canShare?.({ files: [archivo] })) {
        try {
          await navigator.share({ files: [archivo], text: texto });
          marcarNotaDomicilio();
          return;
        } catch (err) {
          if (err?.name === "AbortError") return; // la persona cerró el menú de compartir
        }
      }
      // Sin soporte para compartir archivos: se descarga el PDF y se abre el chat con el texto
      const url = URL.createObjectURL(blob);
      const enlace = document.createElement("a");
      enlace.href = url;
      enlace.download = archivo.name;
      enlace.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      // En computadora se abre WhatsApp Web con el chat del cliente y el texto listo
      const destino = esMovil ? "https://wa.me/52" + digitos : `https://web.whatsapp.com/send?phone=52${digitos}`;
      window.open(`${destino}${esMovil ? "?" : "&"}text=${encodeURIComponent(texto)}`, "_blank", "noopener");
      notify(esMovil ? `La nota se descargó como «${archivo.name}». En WhatsApp toca el clip y adjúntala.` : `Nota descargada. En WhatsApp Web arrastra «${archivo.name}» al chat (se abre la vista previa para agregar comentarios) o usa el clip (+).`, "success");
      marcarNotaDomicilio();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setDescargando(false);
    }
  }

  // Nota simple: cierra la orden en 1 clic (cobro exacto, sin capturar pago) y abre la nota
  async function finalizarRapido() {
    setCerrando(true);
    try {
      const res = await api.post(`/servicios/${id}/finalizar`, { rapido: true, notificar_cliente: true });
      notify("Orden finalizada.", "success");
      await load();
      descargarPdf("remision", "preview");
      return res;
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setCerrando(false);
    }
  }

  async function confirmarCierre() {
    if (textoConfirmar !== "CONFIRMAR") {
      marcarCampo(document.querySelector(".modal-backdrop:last-of-type .modal input"), "Escribe CONFIRMAR, en mayúsculas");
      return;
    }
    setCerrando(true);
    try {
      await cambiarStatus("cerrado");
      setModalCierre(false);
      setTextoConfirmar("");
      notify("Orden finalizada. Se está preparando la nota; puedes mandársela al cliente con «Enviar por WhatsApp».", "success");
      await imprimirNota("remision");
    } finally {
      setCerrando(false);
    }
  }

  async function cambiarIva(aplicar) {
    // Interfaz optimista: la barra de totales se actualiza al instante y se corrige si el servidor falla
    const anterior = servicio;
    const pct = aplicar ? 16 : 0;
    const c = servicio.costos || {};
    const iva = Math.round((c.subtotal || 0) * pct) / 100;
    const total = Math.round(((c.subtotal || 0) + iva) * 100) / 100;
    setServicio({ ...servicio, iva_porcentaje: pct, costos: { ...c, iva, total, saldo_pendiente: Math.round((total - (c.total_abonado || 0)) * 100) / 100 } });
    try {
      const actualizado = await api.put(`/servicios/${id}`, { iva_porcentaje: aplicar ? 16 : 0 });
      setServicio(actualizado);
      notify(aplicar ? "Se aplicará IVA (16%) a esta orden." : "Se quitó el IVA de esta orden.", "success");
    } catch (err) {
      setServicio(anterior);
      notify(err.message, "error");
    }
  }

  function nombrePdf(tipo) {
    const cli = [servicio?.cliente?.nombre_cliente, servicio?.cliente?.paterno_cliente].filter(Boolean).join(" ") || `orden ${id}`;
    const veh = [servicio?.vehiculo?.marca?.nombre_marca, servicio?.vehiculo?.modelo?.nombre_modelo, servicio?.vehiculo?.id_year_vehiculo].filter(Boolean).join(" ");
    const base = [tipo === "remision" ? "Nota" : "Orden", cli, veh].filter(Boolean).join(" - ");
    return `${base.replace(/[\\/:*?"<>|]/g, "")}.pdf`;
  }

  async function descargarPdf(tipo, modo = "descargar") {
    // En navegadores de celular casi nunca hay un visor de PDF integrado
    // para <iframe> (a diferencia de Chrome de escritorio) — el modal con
    // vista previa se ve en blanco. En móvil, se manda directo a
    // descarga, que sí abre bien con el visor nativo del sistema.
    const esMovil = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
    setDescargando(true);
    try {
      const ruta = tipo === "remision" ? `/api/servicios/${id}/nota-remision` : `/api/servicios/${id}/recibo`;
      const res = await fetch(ruta, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.detail || "No se pudo generar el documento.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      if (modo === "preview" && !esMovil) {
        // Se muestra incrustado en un modal de la misma página — nada de
        // pestañas nuevas ni pop-ups: los navegadores las bloquean de
        // formas distintas e impredecibles, y así siempre funciona.
        setPdfTipo(tipo);
        setPdfPreviewUrl(url);
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = nombrePdf(tipo);
      a.click();
      URL.revokeObjectURL(url);
      if (modo === "preview") notify("La nota se descargó. Ábrela con el visor de PDF de tu equipo.", "success");
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setDescargando(false);
    }
  }

  return (
    <>
      <div className="orden-layout">
      <div className="orden-main">
      <div className="orden-hero">
        <div className="orden-hero-top">
          <div>
            <h1 className="orden-hero-titulo">
              <IconoModulo ruta="/servicios" /> Orden #{servicio.id_servicio}
              <span className={`badge badge-${servicio.status === "abierto" ? "petrol" : servicio.status === "cerrado" ? "teal" : "red"}`}>
                {servicio.status === "cerrado" ? "finalizada" : servicio.status}
              </span>
              {servicio.pagado && <span className="badge badge-teal">pagada</span>}
              {domicilio?.existe && <span className="badge-domicilio" title="Servicio a domicilio"><Icono nombre="pin" size={12} /> A domicilio</span>}
            </h1>
            {editandoNombre ? (
              <input
                className="orden-hero-nombre-input"
                autoFocus
                value={nombreTemp}
                onChange={(e) => setNombreTemp(e.target.value)}
                onBlur={() => guardarNombreServicio(nombreTemp)}
                onKeyDown={(e) => { if (e.key === "Enter") guardarNombreServicio(nombreTemp); if (e.key === "Escape") setEditandoNombre(false); }}
              />
            ) : (
              <div
                className={`orden-hero-nombre${puedeEditarOrden ? " orden-hero-nombre-editable" : ""}`}
                title={puedeEditarOrden ? "Clic para cambiar el título de la orden" : undefined}
                onClick={() => { if (!puedeEditarOrden) return; setNombreTemp(servicio.nombre_servicio); setEditandoNombre(true); }}
              >
                {servicio.nombre_servicio}
                {puedeEditarOrden && <IconoAuto valor="✏️" size={13} />}
              </div>
            )}
          </div>
          <div className="orden-hero-herramientas">
            {modDomicilio && servicio.status === "abierto" && (servicio.etapa || "en_proceso") === "en_proceso" && hasPermission("servicios.editar") && (
              <span className="tip-envoltura" title="Dirección, mecánico y código de seguridad. Al guardar se confirma al cliente por WhatsApp">
                <button className={`btn btn-domicilio ${domicilio?.existe ? "activo" : ""}`} onClick={() => setVerDomicilio(true)}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v9.5h7" /><path d="M18.5 12.5c-2 0-3.5 1.5-3.5 3.4 0 2.4 3.5 5.6 3.5 5.6s3.5-3.2 3.5-5.6c0-1.9-1.5-3.4-3.5-3.4z" transform="translate(-0.5 -2)" /><circle cx="18" cy="13.7" r="1.2" />
                  </svg>
                  <span>{domicilio?.existe ? "A domicilio" : "Convertir a servicio a domicilio"}</span>
                </button>
              </span>
            )}
            {servicio.status === "abierto" && tieneMod("seguimiento_qr") && hasPermission("servicios.editar") && hasPermission("servicios.ver_precios") && (
              <span className="tip-envoltura" title="Enlace y QR para que el cliente vea el avance, las refacciones y el monto">
                <button className="btn btn-primary" onClick={() => setVerSeguimiento(true)}><Icono nombre="link" size={18} /><Icono nombre="car" size={18} /> Envío de link a cliente (seguimiento)</button>
              </span>
            )}
            <span className="tip-envoltura" title={servicio.detalles.length > 0 ? "Vista previa de la nota (incluye la inspección, si ya se hizo)" : "La vista previa se activa cuando ya se agregó al menos una refacción"}>
              <button className="icon-btn" onClick={() => { if (bloquearPorRefaccionSinPrecio()) return; descargarPdf("remision", "preview"); }} disabled={descargando || servicio.detalles.length === 0}><IconoAuto valor="🔍" size={18} /></button>
            </span>
            {servicio.status === "cerrado" && (
            <span className="tip-envoltura" title="Descargar la nota de remisión en PDF">
              <button className="btn btn-secondary" onClick={() => descargarPdf("remision")} disabled={descargando}>
                <IconoAuto valor="🖨️" size={18} /> {descargando ? "Generando…" : "Descargar nota"}
              </button>
            </span>
            )}
          </div>
        </div>

        <div className="orden-hero-grid">
          <div className="orden-hero-bloque" style={{ "--acc": "var(--teal-600)", "--acc-soft": "var(--teal-100)", cursor: abierta ? "pointer" : "default" }}
            onClick={() => abierta && hasPermission("servicios.editar") && setEligiendoCV(true)} title={abierta ? "Elegir o cambiar el cliente y el vehículo" : undefined}>
            <span className="orden-hero-icono"><IconoAuto valor="🧑" size={22} /></span>
            <div>
              <div className="orden-hero-etiqueta">Cliente</div>
              <div className="orden-hero-valor">{servicio.cliente ? `${servicio.cliente.nombre_cliente} ${servicio.cliente.paterno_cliente || ""}` : "Toca para elegir…"}</div>
              <div className="orden-hero-meta">{[servicio.cliente?.telefono1, servicio.cliente?.correo_cliente].filter(Boolean).join(" · ") || "Sin teléfono ni correo"}</div>
            </div>
            <button type="button" className={`orden-hero-expandir${fichaTab === "cliente" ? " abierto" : ""}`} aria-expanded={fichaTab === "cliente"} title={`${fichaTab === "cliente" ? "Ocultar" : "Ver"} datos de cliente`}
              onClick={(e) => { e.stopPropagation(); setFichaTab((t) => (t === "cliente" ? null : "cliente")); }}>
              <span>{fichaTab === "cliente" ? "Ocultar" : "Detalles"}</span><span className="orden-hero-flecha">▾</span>
            </button>
          </div>
          <div className="orden-hero-bloque" style={{ "--acc": "var(--blue-600)", "--acc-soft": "var(--blue-100)", cursor: abierta ? "pointer" : "default" }}
            onClick={() => abierta && hasPermission("servicios.editar") && setEligiendoCV(true)} title={abierta ? "Elegir o cambiar el cliente y el vehículo" : undefined}>
            <span className="orden-hero-icono"><IconoAuto valor="🚗" size={22} /></span>
            <div>
              <div className="orden-hero-etiqueta">Vehículo</div>
              <div className="orden-hero-valor">
                {[servicio.vehiculo?.marca?.nombre_marca, servicio.vehiculo?.modelo?.nombre_modelo].filter(Boolean).join(" ") || (servicio.id_cliente ? "Toca para elegir…" : "—")}
              </div>
              <div className="orden-hero-meta">{[
                servicio.km_llegada != null && servicio.km_llegada !== "" && `${Number(servicio.km_llegada).toLocaleString("es-MX")} km`,
                servicio.vehiculo?.placas_vehiculo && `Placas ${servicio.vehiculo.placas_vehiculo}`,
                servicio.vehiculo?.numserie_vehiculo && `VIN ${servicio.vehiculo.numserie_vehiculo}`,
              ].filter(Boolean).join(" · ") || "Sin km, placas ni VIN"}</div>
            </div>
            <button type="button" className={`orden-hero-expandir${fichaTab === "vehiculo" ? " abierto" : ""}`} aria-expanded={fichaTab === "vehiculo"} title={`${fichaTab === "vehiculo" ? "Ocultar" : "Ver"} datos de vehículo`}
              onClick={(e) => { e.stopPropagation(); setFichaTab((t) => (t === "vehiculo" ? null : "vehiculo")); }}>
              <span>{fichaTab === "vehiculo" ? "Ocultar" : "Detalles"}</span><span className="orden-hero-flecha">▾</span>
            </button>
          </div>
          {tieneModuloEmpleados && <div className="orden-hero-bloque" style={{ "--acc": "var(--violet-600)", "--acc-soft": "var(--violet-100)" }}>
            <span className="orden-hero-icono"><IconoAuto valor="👷" size={22} /></span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="orden-hero-etiqueta">Empleado responsable</div>
              {hasPermission("servicios.editar") ? (
                <select value={servicio.id_empleado_responsable ?? ""} onChange={(e) => reasignarEmpleado(e.target.value)} title="Cambiar el responsable de esta orden">
                  <option value="">Sin asignar</option>
                  {empleados.filter((e) => e.activo).map((e) => (
                    <option key={e.id_empleado} value={e.id_empleado}>{e.nombre} {e.paterno || ""}</option>
                  ))}
                </select>
              ) : (
                <div className="orden-hero-valor">{empleados.find((e) => e.id_empleado === servicio.id_empleado_responsable)?.nombre || "Sin asignar"}</div>
              )}
            </div>
          </div>}
        </div>

        <div className="orden-hero-fechas">
          <div className="orden-hero-datos">
          <label className="orden-fecha">
            <span>Fecha de entrada</span>
            <SelectorFecha value={fechaLocal(servicio.fecha_entrada_servicio)} max={fechaLocal(servicio.fecha_salida_servicio) || undefined} disabled={!hasPermission("servicios.editar_fechas")} required
              onChange={(v) => v && cambiarFecha("fecha_entrada_servicio", v)} />
          </label>
          <label className="orden-fecha">
            <span>Fecha de salida</span>
            <SelectorFecha value={fechaLocal(servicio.fecha_salida_servicio)} min={fechaLocal(servicio.fecha_entrada_servicio)} disabled={!hasPermission("servicios.editar_fechas")}
              onChange={(v) => cambiarFecha("fecha_salida_servicio", v)} />
            {!servicio.fecha_salida_servicio && <small>Vacía: la nota usa la fecha del día.</small>}
          </label>
          {[["km_llegada", "Km de entrada"], ["km_salida", "Km de salida"]].map(([campo, etiqueta]) => (
            <label key={campo} className="orden-fecha orden-km">
              <span>{etiqueta}</span>
              <input
                className="orden-km-input" inputMode="numeric" placeholder="Ej. 85000" key={`${campo}-${servicio[campo] ?? ""}`} defaultValue={servicio[campo] ?? ""}
                disabled={!(abierta && hasPermission("servicios.editar"))}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                onBlur={(e) => { const v = e.target.value.replace(/[^\d]/g, ""); if (v !== String(servicio[campo] ?? "")) guardarCampoVehiculo({ [campo]: v }); }}
              />
              <em className="orden-km-sufijo">km</em>
            </label>
          ))}
          </div>
          <button type="button" className={`orden-hero-expandir orden-hero-taller${fichaTab === "taller" ? " abierto" : ""}`} aria-expanded={fichaTab === "taller"} onClick={() => setFichaTab((t) => (t === "taller" ? null : "taller"))}>
            <IconoAuto valor="🏢" size={15} /><span>{fichaTab === "taller" ? "Ocultar datos del taller" : "Datos del taller"}</span><span className="orden-hero-flecha">▾</span>
          </button>
        </div>

      </div>

      <div className={`datos-3-bloques ficha${fichaTab ? "" : " cerrada"}`} data-tab={fichaTab || "vehiculo"}>
        <div className="nota-bloque">
          <div className="nota-bloque-header"><span className="icono"><IconoAuto valor="🧑" size={18} /></span><h2>Datos del cliente</h2></div>
          <div className="nota-bloque-body">
            <dl className="datos-lista">
              <div className="dato"><dt>ID / Cuenta</dt><dd>{servicio.cliente?.numero_cuenta || "—"}</dd></div>
              <div className="dato ancho"><dt>Nombre</dt><dd>{servicio.cliente?.nombre_cliente} {servicio.cliente?.paterno_cliente || ""}</dd></div>
              <div className="dato"><dt>Teléfono</dt><dd className="dato-tel">
                <span>{servicio.cliente?.telefono1 || "—"}</span>
                {(() => {
                  const dig = String(servicio.cliente?.telefono1 || "").replace(/\D/g, "").slice(-10);
                  if (dig.length !== 10) return null;
                  const movil = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
                  const url = movil ? `https://wa.me/52${dig}` : `https://web.whatsapp.com/send?phone=52${dig}`;
                  return (
                    <a className="dato-wa" href={url} target="_blank" rel="noopener noreferrer" title="Escribirle por WhatsApp" aria-label="Escribirle por WhatsApp">
                      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M12.04 2a9.9 9.9 0 0 0-8.45 15.07L2 22l5.07-1.55A9.9 9.9 0 1 0 12.04 2Zm0 18.1a8.2 8.2 0 0 1-4.18-1.14l-.3-.18-3 .92.95-2.93-.2-.31a8.2 8.2 0 1 1 6.73 3.64Zm4.5-6.14c-.25-.12-1.46-.72-1.69-.8-.23-.08-.39-.12-.56.12-.16.25-.64.8-.78.97-.14.16-.29.18-.53.06a6.7 6.7 0 0 1-3.3-2.88c-.25-.43.25-.4.71-1.32.08-.16.04-.3-.02-.42-.06-.12-.56-1.35-.76-1.85-.2-.48-.4-.42-.56-.43h-.47c-.16 0-.43.06-.65.3-.23.25-.86.84-.86 2.05s.88 2.38 1 2.55c.12.16 1.73 2.64 4.19 3.7 1.55.67 2.16.73 2.94.61.47-.07 1.46-.6 1.66-1.17.2-.58.2-1.07.14-1.18-.06-.1-.23-.16-.47-.28Z" /></svg>
                    </a>
                  );
                })()}
              </dd></div>
            </dl>
          </div>
        </div>

        <div className="nota-bloque">
          <div className="nota-bloque-header"><span className="icono"><IconoAuto valor="🚗" size={18} /></span><h2>Datos del vehículo</h2>
          </div>
          <div className="nota-bloque-body datos-vehiculo-body">
            {(() => {
              const veh = servicio.vehiculo;
              const ed = puedeEditarVeh && catVeh;
              // Km se guarda en la orden; marca, modelo, color, placa y VIN, en el vehículo
              const edVeh = ed && hasPermission("vehiculos.editar");
              const texto = (etq, valor, campo, permitido = edVeh) => (
                <div className="dato">
                  <dt>{etq}</dt>
                  <dd>{permitido ? (
                    <input className="veh-input" key={`${campo}-${valor ?? ""}`} defaultValue={valor ?? ""} placeholder="Capturar"
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v !== String(valor ?? "")) guardarCampoVehiculo({ [campo]: v }); }} />
                  ) : (valor || "—")}</dd>
                </div>
              );
              const lista = (etq, valor, campo, opciones, mostrar, deshabilitado) => (
                <div className="dato">
                  <dt>{etq}</dt>
                  <dd>{edVeh ? (
                    <select className="veh-input" value={valor ?? ""} disabled={deshabilitado}
                      onChange={(e) => guardarCampoVehiculo(campo === "id_marca_vehiculo" ? { id_marca_vehiculo: e.target.value ? Number(e.target.value) : null, id_modelo_vehiculo: null } : { [campo]: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">Elegir…</option>
                      {opciones.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  ) : (mostrar || "—")}</dd>
                </div>
              );
              return (
                <dl className="datos-lista">
                  {lista("Marca", veh?.id_marca_vehiculo, "id_marca_vehiculo", (catVeh?.marcas || []).map((m) => ({ value: m.id_marca_vehiculo, label: m.nombre_marca })), veh?.marca?.nombre_marca)}
                  {lista("Modelo", veh?.id_modelo_vehiculo, "id_modelo_vehiculo", (catVeh?.modelos || []).filter((m) => m.id_marca_vehiculo === Number(veh?.id_marca_vehiculo)).map((m) => ({ value: m.id_modelo_vehiculo, label: m.nombre_modelo })), veh?.modelo?.nombre_modelo, !veh?.id_marca_vehiculo)}
                  {texto("Km", servicio.km_llegada, "km_llegada", ed)}
                  {texto("Próximo servicio (km)", servicio.km_proximo_servicio, "km_proximo_servicio", ed)}
                  {lista("Color", veh?.id_color, "id_color", (catVeh?.colores || []).map((c) => ({ value: c.id_color, label: c.nombre_color })), veh?.color?.nombre_color)}
                  {texto("Placa", veh?.placas_vehiculo, "placas_vehiculo")}
                  {texto("VIN", veh?.numserie_vehiculo, "numserie_vehiculo")}
                </dl>
              );
            })()}
            {(() => { var puedeEditarFotoVeh = hasPermission("vehiculos.editar") && !!servicio?.id_vehiculo; return (
            <div className="orden-foto-vehiculo-bloque">
              <div
                className={`orden-foto-vehiculo-miniatura ${fotoVehiculo || puedeEditarFotoVeh ? "orden-foto-vehiculo-click" : ""}`}
                onClick={() => {
                  if (fotoVehiculo) { setVerFotoVeh(true); return; }
                  if (puedeEditarFotoVeh && !subiendoFotoVeh) inputFotoVehRef.current?.click();
                }}
                title={fotoVehiculo ? "Clic para ver la foto en grande" : puedeEditarFotoVeh ? "Clic para agregar una foto" : undefined}
              >
                {fotoVehiculo ? (
                  <img loading="lazy" decoding="async"
                    src={`/uploads/${fotoVehiculo.ruta_archivo}`}
                    alt="Vehículo del cliente"
                    className="orden-foto-vehiculo"
                  />
                ) : (
                  <div className="orden-foto-vehiculo orden-foto-vehiculo-vacia">
                    <Icono nombre="camera" size={22} />
                  </div>
                )}
                {fotoVehiculo && (
                  <span className="orden-foto-vehiculo-overlay"><Icono nombre="search" size={14} /></span>
                )}
              </div>
              {puedeEditarFotoVeh && (
                <>
                  <input ref={inputFotoVehRef} type="file" accept="image/*" style={{ display: "none" }} onChange={cambiarFotoVehiculo} />
                  <button
                    type="button"
                    className="btn btn-secondary btn-foto-vehiculo"
                    onClick={() => inputFotoVehRef.current?.click()}
                    disabled={subiendoFotoVeh}
                  >
                    <Icono nombre="camera" size={14} />
                    {subiendoFotoVeh ? "Subiendo…" : fotoVehiculo ? "Cambiar foto" : "Agregar foto"}
                  </button>
                </>
              )}
            </div>
            ); })()}

            {verFotoVeh && fotoVehiculo && (
              <ModalPortal>
                <div className="modal-backdrop" style={{ background: "rgba(10,12,14,0.82)" }} onClick={(e) => e.target === e.currentTarget && setVerFotoVeh(false)}>
                  <div style={{ position: "relative", maxWidth: "min(90vw, 640px)", maxHeight: "85vh" }}>
                    <button
                      onClick={() => setVerFotoVeh(false)}
                      title="Cerrar" aria-label="Cerrar"
                      style={{
                        position: "absolute", top: -14, right: -14, background: "#fff", color: "var(--ink-900)",
                        border: "1px solid var(--ink-300)", borderRadius: 100, width: 32, height: 32, cursor: "pointer",
                        display: "grid", placeItems: "center", boxShadow: "0 4px 12px rgba(0,0,0,.25)",
                      }}
                    >
                      <IconoAuto valor="✕" size={18} />
                    </button>
                    <img loading="lazy" decoding="async"
                      src={`/uploads/${fotoVehiculo.ruta_archivo}`}
                      alt="Vehículo del cliente"
                      style={{ display: "block", maxWidth: "100%", maxHeight: "85vh", borderRadius: 12, boxShadow: "0 12px 40px rgba(0,0,0,.4)" }}
                    />
                  </div>
                </div>
              </ModalPortal>
            )}
          </div>
        </div>

        <div className="nota-bloque">
          <div className="nota-bloque-header"><span className="icono"><IconoAuto valor="🏢" size={18} /></span><h2>Datos del taller</h2></div>
          <div className="nota-bloque-body datos-vehiculo-body">
            {datosTaller ? (
              <dl className="datos-lista">
                <div className="dato ancho"><dt>Nombre</dt><dd>{datosTaller.nombre_taller || "—"}</dd></div>
                <div className="dato ancho"><dt>Dirección</dt><dd>{datosTaller.direccion || "—"}</dd></div>
                <div className="dato"><dt>RFC</dt><dd>{datosTaller.rfc || "—"}</dd></div>
                <div className="dato"><dt>Código postal</dt><dd>{datosTaller.cp || "—"}</dd></div>
                <div className="dato ancho"><dt>Calle</dt><dd>{datosTaller.calle || "—"}</dd></div>
                <div className="dato"><dt>Estado</dt><dd>{datosTaller.estado?.nombre_estado || "—"}</dd></div>
                <div className="dato"><dt>Municipio</dt><dd>{datosTaller.ciudad?.nombre_ciudad || "—"}</dd></div>
                <div className="dato"><dt>Número</dt><dd>{datosTaller.numero_taller || "—"}</dd></div>
              </dl>
            ) : (
              <div className="empty-state">Cargando…</div>
            )}
          </div>
          <div className="nota-bloque-body" style={{ paddingTop: 0 }}>
            {hasPermission("configuracion.editar") && <Link to="/configuracion-taller" className="datos-taller-editar">Editar datos del taller →</Link>}
          </div>
        </div>
      </div>

      {!abierta && (
        <div className="panel" style={{ borderLeft: "4px solid var(--red-600)", padding: "12px 16px" }}>
          Esta orden está <b>{servicio.status}</b>: las refacciones y abonos ya no se pueden editar. Reábrela con el botón de arriba si necesitas hacer cambios.
        </div>
      )}

      {servicio.es_garantia && (
        <div className="panel" style={{ borderLeft: "4px solid #b5730a", padding: "12px 16px" }}>
          <IconoAuto valor="🛡️" size={18} /> <b>Esta orden es una reclamación de garantía</b> de la{" "}
          <Link to={`/servicios/${servicio.id_servicio_original}`}>orden #{servicio.id_servicio_original}</Link>.
          {servicio.motivo_garantia && <div style={{ marginTop: 6, fontSize: 13 }}>Motivo: {servicio.motivo_garantia}</div>}
        </div>
      )}

      {reclamaciones.length > 0 && (
        <div className="panel" style={{ borderLeft: "4px solid #b5730a" }}>
          <h2 style={{ fontSize: 16, marginBottom: 10 }}><IconoAuto valor="🛡️" size={18} /> Este vehículo volvió por esto ({reclamaciones.length})</h2>
          <table>
            <thead><tr><th>Orden</th><th>Fecha</th><th>Motivo</th><th>Estatus</th></tr></thead>
            <tbody>
              {reclamaciones.map((r) => (
                <tr key={r.id_servicio} style={{ cursor: "pointer" }} onClick={() => navigate(`/servicios/${r.id_servicio}`)}>
                  <td><Link to={`/servicios/${r.id_servicio}`}>#{r.id_servicio}</Link></td>
                  <td>{new Date(r.fecha_entrada_servicio).toLocaleDateString("es-MX")}</td>
                  <td>{r.motivo_garantia || "—"}</td>
                  <td><span className={`badge ${r.status === "abierto" ? "badge-petrol" : r.status === "cerrado" ? "badge-teal" : "badge-red"}`}>{r.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <BloqueNota
        icono="🔧"
        titulo="Refacciones"
        accion={
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {hasPermission("servicios.editar") && abierta && detallesRef.length > 0 && (
              <button className="btn btn-agregar btn-borrar-todo" onClick={borrarTodasRefacciones}>
                <Icono nombre="trash" size={18} /> Borrar todas
              </button>
            )}
            {puedeEditarOrden && (
            <button className="btn btn-agregar" onClick={() => setAddingDetalle(true)} disabled={!abierta}>
              <Icono nombre="add" size={18} /> Agregar refacción
            </button>
            )}
          </div>
        }
      >
        {detallesRef.length === 0 ? (
          <div className="empty-state">Esta orden todavía no tiene refacciones. Usa «Agregar refacción» para empezar.</div>
        ) : (
          <table className="tabla-refacciones">
            <thead>
              <tr>
                <th aria-label="Mover"></th>
                <th>Descripción</th>
                <th>Categoría</th>
                <th>Cantidad</th>
                <th>Precio unitario</th>
                <th>Precio final</th>
                <th aria-label="Acciones"></th>
              </tr>
            </thead>
            <tbody>
              {detallesRef.map((d, idx) => {
                const ref = refacciones.find((r) => r.id_refaccion === d.id_refaccion);
                const clave = ref?.categoria ? `${ref.categoria}${ref.subcategoria ? " / " + ref.subcategoria : ""}` : "Sin categoría";
                const puedeArrastrar = puedeEditarOrden && abierta;
                return (
                  <tr
                    key={d.id_servicio_detalle}
                    className={`fila-arrastrable ${sobreDetalleIdx === idx ? "fila-sobre" : ""}`}
                    draggable={puedeArrastrar}
                    onDragStart={() => { dragDetalleRef.current = idx; }}
                    onDragOver={(e) => { if (!puedeArrastrar) return; e.preventDefault(); setSobreDetalleIdx(idx); }}
                    onDragLeave={() => setSobreDetalleIdx((v) => (v === idx ? null : v))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setSobreDetalleIdx(null);
                      if (dragDetalleRef.current == null) return;
                      reordenarDetalles(dragDetalleRef.current, idx, detallesRef);
                      dragDetalleRef.current = null;
                    }}
                    onDragEnd={() => { dragDetalleRef.current = null; setSobreDetalleIdx(null); }}
                  >
                    <td className="celda-arrastre">
                      {puedeArrastrar && <span className="asa-arrastre" title="Arrastra para reordenar"><Icono nombre="list" size={16} /></span>}
                    </td>
                    <td className="celda-descripcion">{d.descripcion || "—"}</td>
                    <td className="celda-categoria"><span className="chip-cat-ref">{clave}</span></td>
                    <td>
                      <input
                        key={`c-${d.id_servicio_detalle}-${d.cantidad}`} data-det={d.id_servicio_detalle} data-campo="c" onKeyDown={(e) => irSiguienteRefaccion(e, "c")} type="number" defaultValue={d.cantidad || 1} disabled={!abierta || !puedeEditarOrden}
                        onBlur={(e) => { const v = Number(e.target.value) || 1; if (v !== d.cantidad) handleUpdateDetalle(d.id_servicio_detalle, { cantidad: v }); }}
                      />
                    </td>
                    <td>
                      <input
                        key={`u-${d.id_servicio_detalle}-${d.costo_refaccion}-${d.cantidad}`} data-det={d.id_servicio_detalle} data-campo="u" onKeyDown={(e) => irSiguienteRefaccion(e, "u")} type="number" step="0.01"
                        defaultValue={Math.round(((d.costo_refaccion || 0) / (d.cantidad || 1)) * 100) / 100} disabled={!abierta || !puedeEditarOrden}
                        onBlur={(e) => {
                          const v = Number(e.target.value) || 0;
                          const cant = d.cantidad || 1;
                          if (v === 0) { handleUpdateDetalle(d.id_servicio_detalle, { costo_refaccion: 0, cantidad: 1 }); return; }
                          const total = Math.round(v * cant * 100) / 100;
                          if (total !== d.costo_refaccion) handleUpdateDetalle(d.id_servicio_detalle, { costo_refaccion: total, cantidad: cant });
                        }}
                      />
                    </td>
                    <td className="celda-total">{fmt(d.costo_refaccion || 0)}</td>
                    <td>
                      {puedeEditarOrden && <button className="btn btn-danger btn-sm" title="Quitar" aria-label="Quitar" onClick={() => handleDeleteDetalle(d.id_servicio_detalle)} disabled={!abierta}><Icono nombre="trash" size={18} /></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

      </BloqueNota>

      <BloqueNota
        icono="🛠️"
        titulo="Mano de obra"
        accion={
          puedeEditarOrden && (
            <div className="mo-acciones">
              <button className="btn btn-agregar" onClick={() => setAddingManoObra(true)} disabled={!abierta}>
                <Icono nombre="add" size={18} /> Agregar mano de obra
              </button>
            </div>
          )
        }
      >
        {detallesMO.length === 0 ? (
          <div className="empty-state">Todavía no hay mano de obra. Usa «Agregar mano de obra» para capturar lo que cobras por el trabajo.</div>
        ) : (
          <table className="tabla-refacciones">
            <thead>
              <tr>
                <th aria-label="Mover"></th>
                <th>Descripción</th>
                <th>Tipo</th>
                <th>Cantidad</th>
                <th>Precio unitario</th>
                <th>Precio final</th>
                <th aria-label="Acciones"></th>
              </tr>
            </thead>
            <tbody>
              {detallesMO.map((d, idx) => {
                const puedeArrastrar = puedeEditarOrden && abierta;
                const cant = d.cantidad || 1;
                return (
                  <tr
                    key={d.id_servicio_detalle}
                    className={`fila-arrastrable ${sobreDetalleIdx === `mo${idx}` ? "fila-sobre" : ""}`}
                    draggable={puedeArrastrar}
                    onDragStart={() => { dragDetalleRef.current = idx; }}
                    onDragOver={(e) => { if (!puedeArrastrar) return; e.preventDefault(); setSobreDetalleIdx(`mo${idx}`); }}
                    onDragLeave={() => setSobreDetalleIdx((v) => (v === `mo${idx}` ? null : v))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setSobreDetalleIdx(null);
                      if (dragDetalleRef.current == null) return;
                      reordenarDetalles(dragDetalleRef.current, idx, detallesMO);
                      dragDetalleRef.current = null;
                    }}
                    onDragEnd={() => { dragDetalleRef.current = null; setSobreDetalleIdx(null); }}
                  >
                    <td className="celda-arrastre">
                      {puedeArrastrar && <span className="asa-arrastre" title="Arrastra para reordenar"><Icono nombre="list" size={16} /></span>}
                    </td>
                    <td className="celda-descripcion">{d.descripcion || "—"}</td>
                    <td className="celda-categoria"><span className="chip-cat-ref">Mano de obra</span></td>
                    <td>
                      <input
                        key={`mc-${d.id_servicio_detalle}-${d.cantidad}`} type="number" min="1" defaultValue={cant} disabled={!abierta || !puedeEditarOrden}
                        onBlur={(e) => { const v = Math.max(Number(e.target.value) || 1, 1); if (v !== cant) guardarManoObra(d, { cantidad: v, unitario: (d.costo_mano_obra || 0) / cant }); }}
                      />
                    </td>
                    <td>
                      <input
                        key={`mu-${d.id_servicio_detalle}-${d.costo_mano_obra}-${d.cantidad}`} type="number" step="0.01"
                        defaultValue={Math.round(((d.costo_mano_obra || 0) / cant) * 100) / 100} disabled={!abierta || !puedeEditarOrden}
                        onBlur={(e) => { const v = Number(e.target.value) || 0; const actual = Math.round(((d.costo_mano_obra || 0) / cant) * 100) / 100; if (v !== actual) guardarManoObra(d, { cantidad: cant, unitario: v }); }}
                      />
                    </td>
                    <td className="celda-total">{fmt(d.costo_mano_obra || 0)}</td>
                    <td>
                      {puedeEditarOrden && <button className="btn btn-danger btn-sm" title="Quitar" aria-label="Quitar" onClick={() => handleDeleteDetalle(d.id_servicio_detalle, true)} disabled={!abierta}><Icono nombre="trash" size={18} /></button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </BloqueNota>

      <div ref={finOrdenRef} className="fin-orden-sentinela" aria-hidden="true" />

      {(() => {
        // Ya cobrada: no queda saldo que mostrar, así que la barra muestra el total
        const cobrada = servicio.costos.saldo_pendiente <= 0 && servicio.costos.total > 0;
        const detalleVisible = servicio.costos.total > 0; // siempre visible: el total y el detalle no dependen del scroll
        return (
      <div className={`saldo-flotante ${detalleVisible ? "saldo-flotante-abierta" : "atenuada"}`} key={servicio.costos.saldo_pendiente} title="Desliza hasta el final de la orden para ver el detalle de costos">
        {!detalleVisible && (
          <div className="saldo-flotante-resumen">
            <span className="saldo-flotante-monto mono">{fmt(cobrada ? servicio.costos.total : servicio.costos.saldo_pendiente)}</span>
          </div>
        )}
        {!detalleVisible && servicio.costos.total > 0 && (
          <div className="saldo-flotante-hint">
            {cobrada
              ? (abierta ? "Pagada — falta cerrar la orden" : "Orden cerrada · total")
              : "Desliza hasta el final para ver el detalle ↓"}
          </div>
        )}
        {detalleVisible && (
          <div className="saldo-flotante-fila">
            <div className="saldo-flotante-detalle">
              <div className="saldo-flotante-detalle-item">
                <span className="saldo-flotante-detalle-etq">Subtotal</span>
                <span className="saldo-flotante-detalle-val mono">{fmt(servicio.costos.subtotal)}</span>
              </div>
              <div className="saldo-flotante-detalle-item">
                <span className="saldo-flotante-detalle-etq saldo-iva-titulo">
                  IVA
                  {hasPermission("servicios.editar") && abierta && (
                    <label className="saldo-iva-check" title="Aplicar IVA (16%)">
                      <span className="switch-moderno">
                        <input type="checkbox" checked={servicio.iva_porcentaje > 0} onChange={(e) => cambiarIva(e.target.checked)} />
                        <span className="switch-moderno-track" />
                        <span className="switch-moderno-thumb" />
                      </span>
                    </label>
                  )}
                </span>
                <span className="saldo-flotante-detalle-val mono">{fmt(servicio.costos.iva)}</span>
              </div>
              {servicio.costos.total_abonado > 0 && (
                <div className="saldo-flotante-detalle-item">
                  <span className="saldo-flotante-detalle-etq">{(servicio.abonos || []).length > 1 ? `Abonos (${servicio.abonos.length})` : "Abono"}</span>
                  <span className="saldo-flotante-detalle-val mono">{fmt(servicio.costos.total_abonado)}</span>
                </div>
              )}
            </div>
            <div className="saldo-flotante-totales">
              <div className="saldo-flotante-total">
                <span className={`saldo-flotante-estado ${cobrada ? "pagado" : "restante"}`}>{cobrada ? "PAGADO" : "RESTANTE"}</span>
                <span className="saldo-flotante-monto saldo-restante mono">{fmt(servicio.costos.saldo_pendiente)}</span>
              </div>
              <div className="saldo-flotante-total">
                <span className="saldo-flotante-estado total">TOTAL</span>
                <span className="saldo-flotante-monto saldo-total-orig mono">{fmt(servicio.costos.total)}</span>
              </div>
            </div>
          </div>
        )}
      </div>
        );
      })()}

      <BloqueNota
        icono="📝"
        titulo="Comentarios y abonos"
        accion={
          hasPermission("servicios.editar") && !servicio.pagado && (
            <button className="btn btn-agregar" onClick={() => setAddingAbono(true)} disabled={!abierta}>
              <Icono nombre="cash" size={18} /> Registrar abono
            </button>
          )
        }
      >
        <div className="comentarios-abonos-split">
          <div className="comentarios-abonos-col">
            <div className="subbloque-titulo">Comentarios finales</div>
            <div className="field full">
              <label>Aparecen en el recibo y la nota de remisión</label>
              <textarea
                value={comentariosFinales}
                readOnly={!puedeEditarOrden}
                onChange={(e) => puedeEditarOrden && setComentariosFinales(e.target.value)}
                placeholder="Ej. Se recomienda revisar las balatas traseras en el próximo servicio."
              />
            </div>
          </div>

          <div className="comentarios-abonos-col">
            <div className="subbloque-titulo">Abonos registrados</div>
            {servicio.abonos.length === 0 ? (
              <div className="empty-state">Todavía no se han registrado abonos.</div>
            ) : (
              <div className="tabla-abonos-wrap">
              <table className="tabla-abonos">
                <thead>
                  <tr><th>#</th><th>Fecha</th><th>Tipo de pago</th><th>Monto</th><th>Cambio</th><th>Comentario</th><th aria-label="Acciones"></th></tr>
                </thead>
                <tbody>
                  {servicio.abonos.map((a) => {
                    const comision = comisiones.find((c) => c.tipo_pago === a.tipo_pago);
                    return (
                      <tr key={a.id_abono}>
                        <td>{a.numero_abono}</td>
                        <td>{new Date(a.fecha_pago).toLocaleDateString("es-MX")}</td>
                        <td>
                          {a.tipo_pago === "tarjeta" ? "Tarjeta" : a.tipo_pago === "mixto" ? "Mixto" : "Efectivo"}
                          {comision?.porcentaje > 0 && <div style={{ fontSize: 11, color: "var(--ink-500)" }}>Comisión: {comision.porcentaje}%</div>}
                          {a.tipo_pago === "mixto" && (
                            <div style={{ fontSize: 11, color: "var(--ink-500)" }}>Efvo: {fmt(a.desglose_mixto_efectivo)} · Tarj: {fmt(a.desglose_mixto_tarjeta)}</div>
                          )}
                        </td>
                        <td className="mono">{fmt(a.monto_abono)}</td>
                        <td className="mono">{a.cambio > 0 ? fmt(a.cambio) : "—"}</td>
                        <td>{a.comentario || "—"}</td>
                        <td>
                          {hasPermission("servicios.editar") && (
                            <button className="btn btn-danger btn-sm" title="Borrar abono" aria-label="Borrar abono" onClick={() => handleDeleteAbono(a.id_abono)} disabled={!abierta || servicio.pagado}><Icono nombre="trash" size={18} /></button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>
      </BloqueNota>

      <BloqueNota icono="📸" titulo="Fotos">
        <FotoGaleria entidadTipo="servicio" entidadId={servicio.id_servicio} puedeEditar={hasPermission("servicios.editar")} />
      </BloqueNota>

      </div>

      <aside className="orden-aside">
        <div className="nota-bloque lateral-bloque">
          <div className="nota-bloque-header">
            <span className="icono"><IconoAuto valor="🧾" size={18} /></span>
            <h2>Opciones de la nota</h2>
          </div>
          <div className="nota-bloque-body">
            <div className="lateral-acciones">
              {abierta && puedeEditarOrden && (() => {
                // Cobrar solo se activa si queda saldo; ya pagada, lo que falta es cerrarla
                const haySaldo = servicio.costos.saldo_pendiente > 0;
                const abrir = () => { if (bloquearPorRefaccionSinPrecio()) return; setModalCierre(true); };
                if (datosTaller?.nota_simple) {
                  return servicio.costos.total > 0 ? (
                    <button className="btn btn-cobrar" onClick={() => { if (bloquearPorRefaccionSinPrecio()) return; finalizarRapido(); }} disabled={cerrando}
                      title="Cierra la orden y genera la nota en un solo paso, sin capturar el pago">
                      <IconoAuto valor="✅" size={20} /> {cerrando ? "Finalizando…" : "Finalizar orden"}
                    </button>
                  ) : null;
                }
                return haySaldo ? (
                  <button className="btn btn-cobrar" onClick={abrir}
                    title="Cobrar el saldo, cerrar la orden, generar la nota y avisar al cliente">
                    <IconoAuto valor="💵" size={20} /> Cobrar {fmt(servicio.costos.saldo_pendiente)}
                  </button>
                ) : (
                  <>
                    <button className="btn btn-cobrar" disabled title="Esta orden no tiene saldo por cobrar">
                      <IconoAuto valor="💵" size={20} /> Cobrar
                    </button>
                    {servicio.costos.total > 0 && (
                      <button className="btn btn-primary" onClick={abrir} title="Cerrar la orden, generar la nota y avisar al cliente">
                        <IconoAuto valor="🧾" size={18} /> Cerrar orden y generar nota
                      </button>
                    )}
                  </>
                );
              })()}
              {servicio.detalles.length > 0 && hasPermission("servicios.ver_precios") && (
                <button className="btn btn-primary" onClick={() => { if (bloquearPorRefaccionSinPrecio()) return; imprimirNota("remision"); }} disabled={descargando} title="Imprimir la nota ahora">
                  <IconoAuto valor="🖨️" size={18} /> Imprimir nota
                </button>
              )}
              {servicio.detalles.length > 0 && hasPermission("servicios.ver_precios") && (
                <button className="btn btn-secondary" onClick={() => { if (bloquearPorRefaccionSinPrecio()) return; imprimirNota("remision", "ticket"); }} disabled={descargando} title="Imprimir la nota en formato ticket (impresora térmica de 80 mm)">
                  <IconoAuto valor="🧾" size={18} /> Imprimir ticket
                </button>
              )}
              <button className="btn btn-secondary" onClick={() => { if (bloquearPorRefaccionSinPrecio()) return; enviarWhatsApp(); }} title="Abrir WhatsApp con el resumen de la orden para el cliente">
                <IconoAuto valor="💬" size={18} /> Enviar por WhatsApp
              </button>
              {servicio.status === "cerrado" && hasPermission("servicios.ver_precios") && (
                <button className="btn btn-secondary" onClick={() => descargarPdf("remision")} disabled={descargando} title="Descargar la nota de remisión en PDF">
                  <IconoAuto valor="📋" size={18} /> Nota de remisión
                </button>
              )}
              {facturaOrden ? (
                <Link className="btn btn-secondary" to="/facturacion" title="Ver la factura de esta orden">
                  <IconoAuto valor="📑" size={18} /> Factura {facturaOrden.serie}-{facturaOrden.folio}{facturaOrden.estado !== "timbrada" ? " (cancelación pendiente)" : ""}
                </Link>
              ) : servicio.status === "cerrado" && hasPermission("facturacion.crear") && (
                <button className="btn btn-secondary" onClick={() => navigate("/facturacion", { state: { idServicio: servicio.id_servicio } })} title="Emitir la factura (CFDI) de esta orden">
                  <IconoAuto valor="📑" size={18} /> Facturar
                </button>
              )}
              {servicio.status === "cerrado" && !servicio.es_garantia && hasPermission("servicios.crear") && (
                <button className="btn btn-secondary" onClick={() => navigate("/servicios", { state: { garantiaOriginal: servicio } })} title="Abrir una orden de garantía ligada a esta">
                  <IconoAuto valor="🛡️" size={18} /> Reclamar garantía
                </button>
              )}
              {!abierta && puedeEditarOrden && (
                <button className="btn btn-secondary" onClick={() => cambiarStatus("abierto")} title="Volver a abrir la orden para editarla">↺ Reabrir orden</button>
              )}
              {hasPermission("servicios.eliminar") && !servicio.id_vehiculo && servicio.status === "abierto" && (servicio.etapa || "en_proceso") === "en_proceso"
                && (servicio.historial_etapas || []).length <= 1 && !(servicio.detalles || []).length && !(servicio.abonos || []).length && (
                <button className="btn btn-danger" onClick={eliminarBorrador} title="Solo órdenes sin vehículo y sin movimientos"><IconoAuto valor="🗑️" size={18} /> Eliminar orden</button>
              )}
              {puedeEditarOrden && servicio.status !== "cancelado" && servicio.status !== "cerrado" && !(servicio.costos.total_abonado > 0 && servicio.costos.saldo_pendiente <= 0) && (
                <button className="btn btn-danger" onClick={() => cambiarStatus("cancelado")} title="Cancelar la orden (solo si no está pagada)"><IconoAuto valor="✕" size={18} /> Cancelar orden</button>
              )}
            </div>
          </div>
        </div>
        <EstatusLateral servicio={servicio} puedeEditar={hasPermission("servicios.editar")} onActualizado={setServicio} />
      </aside>
      </div>

      {eligiendoCV && (
        <ElegirClienteVehiculo
          idCliente={servicio.id_cliente}
          idVehiculo={servicio.id_vehiculo}
          onConfirmar={guardarClienteVehiculo}
          onCerrar={() => setEligiendoCV(false)}
        />
      )}

      {pdfPreviewUrl && (
        <ModalPortal>
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) { URL.revokeObjectURL(pdfPreviewUrl); setPdfPreviewUrl(null); } }}>
          <div className="modal modal-pdf">
            <div className="modal-pdf-header">
              <span><IconoAuto valor="📄" size={18} /> Vista previa de la nota</span>
              <div style={{ display: "flex", gap: 10 }}>
                <a className="btn btn-secondary btn-sm" href={pdfPreviewUrl} download={nombrePdf(pdfTipo)}>Descargar</a>
                <button className="btn btn-secondary btn-sm" onClick={() => { URL.revokeObjectURL(pdfPreviewUrl); setPdfPreviewUrl(null); }}>Cerrar <IconoAuto valor="✕" size={18} /></button>
              </div>
            </div>
            <iframe src={`${pdfPreviewUrl}#toolbar=0`} title="Vista previa de la nota" className="modal-pdf-frame" />
          </div>
        </div>
        </ModalPortal>
      )}

      {/* Botones flotantes: inspección y chat de la orden */}
      <div className="fab-grupo">
        {abierta && tieneMod("inspeccion_digital") && (
          <button type="button" className="fab-pill fab-inspeccion" onClick={() => setVerRecepcion(true)} title="Recepción del vehículo (daños) y avance por zonas">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 15l1.6-4.6A2 2 0 0 1 6.5 9h11a2 2 0 0 1 1.9 1.4L21 15" />
              <rect x="3" y="15" width="18" height="4" rx="1.5" />
              <circle cx="7.5" cy="17" r=".6" /><circle cx="16.5" cy="17" r=".6" />
            </svg>
            <span>Recepción y avance</span>
          </button>
        )}
        {abierta && tieneMod("inspeccion_digital") && (puedeEditarOrden || inspeccionActual) && (
          <button
            type="button"
            className="fab-pill fab-inspeccion"
            onClick={() => setMostrandoInspeccion(true)}
            title={inspeccionActual ? "Ver / editar la inspección del vehículo" : "Nueva inspección del vehículo"}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="5" y="4" width="14" height="17" rx="2" />
              <path d="M9 4V3h6v1" />
              <path d="M8.5 13l2.3 2.3L15.5 10.6" />
            </svg>
            <span>Inspección</span>
          </button>
        )}
        {tieneMod("chat_ordenes") && <button
          type="button"
          className="fab-pill fab-chat"
          onClick={() => { setChatAbierto((v) => !v); setEstatusAbierto(false); }}
          title="Chat de la orden"
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
            <path d="M9 11h6M9 14h4" />
          </svg>
          <span>Chat</span>
        </button>}
      </div>
      {chatAbierto && tieneMod("chat_ordenes") && (
        <div className="chat-flotante">
          <div className="chat-flotante-header">
            <span><IconoAuto valor="💬" size={18} /> Chat de la orden</span>
            <button className="chat-flotante-cerrar" title="Cerrar chat" onClick={() => setChatAbierto(false)}><IconoAuto valor="✕" size={18} /></button>
          </div>
          <div className="chat-flotante-body">
            <ChatOrden servicioId={servicio.id_servicio} nombreCliente={`${servicio.cliente?.nombre_cliente || ""} ${servicio.cliente?.paterno_cliente || ""}`.trim()} />
          </div>
        </div>
      )}

      {addingManoObra && (
        <FormModal
          title="Agregar mano de obra"
          icono="🛠️"
          subtitulo={`Trabajo a cobrar en la orden #${servicio.id_servicio}.`}
          fields={[
            { name: "descripcion", label: "Descripción", required: true, full: true, autofoco: true, placeholder: "Ej. Cambio de balatas, afinación mayor…" },
            { name: "cantidad", label: "Cantidad", type: "number" },
            { name: "precio_unitario", label: "Precio unitario", type: "number", required: true, grande: true },
          ]}
          initialValues={{ descripcion: "Mano de Obra", cantidad: 1 }}
          onSubmit={handleAddManoObra}
          onClose={() => setAddingManoObra(false)}
        />
      )}

      {addingDetalle && (() => {
        const q = busquedaMulti.trim().toLowerCase();
        const porBusqueda = refacciones.filter((r) => !q || contiene(r.nombre_refaccion || "", q));
        const refaccionesFiltradas = porBusqueda.filter((r) =>
          (filtroCategoriaMulti.length === 0 || filtroCategoriaMulti.includes(r.categoria || "Sin categoría")) &&
          (!zonaRef || (zonaRef === "otras" ? zonasRefaccion(r).length === 0 : zonasRefaccion(r).includes(zonaRef)))
        );
        // Se muestran TODAS las refacciones del catálogo — si el vehículo de esta
        // orden tiene inventario específico, se usa ese stock/precio real.
        function inventarioDe(idRefaccion) {
          return inventarioVehiculo.find((inv) => inv.id_refaccion === idRefaccion);
        }
        // Refacciones que ya quedaron guardadas en la orden (de esta sesión del
        // modal o de antes) — se muestran fijas con una marca, para no agregarlas
        // de nuevo por accidente y para ver de un vistazo qué ya se guardó.
        const idsEnOrden = new Set((servicio.detalles || []).map((d) => d.id_refaccion));
        const conteoCat = {};
        refacciones.forEach((r) => { const k = r.categoria || "Sin categoría"; conteoCat[k] = (conteoCat[k] || 0) + 1; });
        const grupos = {};
        refaccionesFiltradas.forEach((r) => {
          const clave = r.categoria || "Sin categoría";
          if (!grupos[clave]) grupos[clave] = [];
          grupos[clave].push(r);
        });
        const clavesOrdenadas = Object.keys(grupos).sort((a, b) => (a === "Sin categoría" ? 1 : b === "Sin categoría" ? -1 : a.localeCompare(b)));
        const totalMarcadas = Object.keys(seleccionMultiple).length;
        const cerrar = () => { setAddingDetalle(false); setSeleccionMultiple({}); setBusquedaMulti(""); setFiltroCategoriaMulti([]); setZonaRef(null); };
        return (
          <ModalPortal>
          <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && setAddingDetalle(false)}>
            <div className="modal modal-grande add-ref">
              <button type="button" className="x-cerrar" title="Cerrar" aria-label="Cerrar" onClick={cerrar}><Icono nombre="close" size={20} /></button>
              <div className="add-ref-cab">
                <h2>Agregar refacciones</h2>
                <input className="add-ref-buscar" placeholder="Buscar refacción…" value={busquedaMulti} onChange={(e) => setBusquedaMulti(e.target.value)} />
                <button type="button" className={`btn btn-secondary btn-sm add-ref-modo${verAutoRef ? " on" : ""}`} aria-pressed={verAutoRef}
                  onClick={() => { setVerAutoRef((v) => !v); setZonaRef(null); }} title="Elegir la zona del auto para ver solo sus refacciones">
                  {verAutoRef ? "Ocultar auto" : "Elegir en el auto"}
                </button>
                {hasPermission("refacciones.crear") && (
                  <button type="button" className="btn btn-secondary btn-sm add-ref-nueva" onClick={() => setCreandoRefaccion({})}>
                    <Icono nombre="add" size={16} /> Nueva refacción
                  </button>
                )}
              </div>
              <FiltroChips multiple items={conteoCat} valor={filtroCategoriaMulti} onChange={setFiltroCategoriaMulti} total={refacciones.length} />

              <div className="add-ref-cuerpo">
              {verAutoRef && <SelectorZonaRefacciones refacciones={porBusqueda} seleccion={seleccionMultiple} zona={zonaRef} onZona={setZonaRef} />}
              <div className="tarjetas-refaccion-grid add-ref-grid">
                {refaccionesFiltradas.length === 0 ? (
                  <div className="empty-state">
                    No hay refacciones que coincidan.
                    {hasPermission("refacciones.crear") && (
                      <div style={{ marginTop: 10 }}>
                        <button type="button" className="btn btn-primary" onClick={() => setCreandoRefaccion({ nombre_refaccion: busquedaMulti.trim() })}>
                          <Icono nombre="add" size={16} /> Agregar al catálogo{busquedaMulti.trim() ? ` «${busquedaMulti.trim()}»` : ""}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  clavesOrdenadas.map((clave) => (
                    <div key={`grupo-${clave}`} className="add-ref-grupo">
                      <div className="add-ref-grupo-titulo">{clave} <span>{grupos[clave].length}</span></div>
                      <div className="add-ref-tarjetas">
                        {grupos[clave].map((r) => {
                          const inv = inventarioDe(r.id_refaccion);
                          const enOrden = idsEnOrden.has(r.id_refaccion);
                          const marcada = !!seleccionMultiple[r.id_refaccion];
                          const stock = inv ? inv.cantidad : (r.cantidad_refaccion ?? 0);
                          const precio = (inv ? inv.preciocliente : r.preciocliente_refaccion) || (inv ? inv.preciopropio : r.preciopropio_refaccion) || 0;
                          const cant = seleccionMultiple[r.id_refaccion]?.cantidad || 1;
                          if (enOrden) {
                            return (
                              <div key={r.id_refaccion} className="add-ref-tarjeta agregada" title="Ya está en esta orden">
                                <span className="add-ref-check agregada">✓</span>
                                <div className="add-ref-nombre">{r.nombre_refaccion}</div>
                                <div className="add-ref-meta">
                                  <span className="add-ref-aviso agregada">Ya en la orden</span>
                                </div>
                              </div>
                            );
                          }
                          return (
                            <div key={r.id_refaccion} className={`add-ref-tarjeta ${marcada ? "on" : ""}`} onClick={() => alternarSeleccionMultiple(r.id_refaccion, !marcada)}>
                              {marcada ? (
                                <span className="add-ref-check">✓</span>
                              ) : stock > 0 ? (
                                <button
                                  type="button"
                                  className="add-ref-check add-ref-check-rapido"
                                  title="Agregar esta refacción de inmediato"
                                  aria-label="Agregar rápido"
                                  disabled={guardandoMultiple}
                                  onClick={(e) => { e.stopPropagation(); agregarRapido(r); }}
                                >
                                  +
                                </button>
                              ) : (
                                <span className="add-ref-check" title="Sin stock — captura la cantidad para agregarla de todos modos">+</span>
                              )}
                              {renombrando?.id === r.id_refaccion ? (
                                <input
                                  className="add-ref-nombre-input"
                                  autoFocus
                                  value={renombrando.texto}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => setRenombrando({ id: r.id_refaccion, texto: e.target.value })}
                                  onBlur={guardarNombreRefaccion}
                                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setRenombrando(null); }}
                                />
                              ) : (
                                <div className="add-ref-nombre">{r.nombre_refaccion}</div>
                              )}
                              {hasPermission("refacciones.editar") && renombrando?.id !== r.id_refaccion && (
                                <button
                                  type="button"
                                  className="add-ref-editar"
                                  title="Editar el nombre de esta refacción"
                                  aria-label="Editar nombre"
                                  onClick={(e) => { e.stopPropagation(); setRenombrando({ id: r.id_refaccion, texto: r.nombre_refaccion }); }}
                                >
                                  ✎
                                </button>
                              )}
                              <div className="add-ref-meta">
                                <span className={`add-ref-stock ${stock <= 0 ? "cero" : ""}`}>Stock {stock}</span>
                                {precio > 0 && <span className="add-ref-precio">${precio}</span>}
                                {<span className={"add-ref-aviso add-ref-cantidad" + (marcada ? " on" : "")} title={!inv ? "Sin inventario para este vehículo — no se descontará stock" : undefined}>Cantidad {cant}</span>}
                              </div>
                              {marcada && (
                                <div className="add-ref-cant" onClick={(e) => e.stopPropagation()}>
                                  <button type="button" onClick={() => cambiarCantidadMultiple(r.id_refaccion, cant - 1)} aria-label="Menos">−</button>
                                  <input type="number" min={1} value={cant} onChange={(e) => cambiarCantidadMultiple(r.id_refaccion, e.target.value)} />
                                  <button type="button" onClick={() => cambiarCantidadMultiple(r.id_refaccion, cant + 1)} aria-label="Más">+</button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
              </div>

              <div className="modal-actions">
                <button className="btn btn-secondary" onClick={cerrar}>{totalMarcadas > 0 ? "Cancelar" : "Cerrar"}</button>
                <button className="btn btn-primary" onClick={guardarSeleccionMultiple} disabled={guardandoMultiple || totalMarcadas === 0}>
                  {guardandoMultiple ? "Agregando…" : totalMarcadas ? `Agregar ${totalMarcadas} a la orden` : "Elige refacciones"}
                </button>
              </div>
            </div>
          </div>
          </ModalPortal>
        );
      })()}

      {creandoRefaccion && (
        <FormModal
          title="Nueva refacción"
          icono="⚙️"
          subtitulo="Se agrega al catálogo y queda seleccionada para esta orden."
          compacto
          fields={fieldsNuevaRefaccion}
          grupos={{ general: { icono: "⚙️", titulo: "Datos generales" } }}
          initialValues={creandoRefaccion}
          onSubmit={handleCrearRefaccion}
          onClose={() => setCreandoRefaccion(null)}
        />
      )}

      {addingAbono && (
        <FormModal
          title="Registrar abono"
          icono="💲"
          colorAcento="teal"
          subtitulo={`Pago a cuenta de la orden #${servicio.id_servicio}.`}
          fields={(values) => {
            const campos = [];
            if (values.tipo_pago !== "mixto") campos.push({ name: "monto_abono", label: "Monto", type: "number", required: true, full: true, autofoco: true, grande: true });
            campos.push({
              name: "tipo_pago", label: "Tipo de pago", type: "select", full: values.tipo_pago === "mixto",
              options: [{ value: "efectivo", label: "Efectivo" }, { value: "tarjeta", label: "Pago con tarjeta" }, { value: "mixto", label: "Mixto" }],
            });
            if (values.tipo_pago === "mixto") {
              campos.push({ name: "desglose_mixto_efectivo", label: "Efectivo", type: "number", autofoco: true, grande: true });
              campos.push({ name: "desglose_mixto_tarjeta", label: "Tarjeta", type: "number", grande: true });
            }
            campos.push({ name: "comentario", label: "Comentario", type: "textarea", full: true });
            return campos;
          }}
          initialValues={{ tipo_pago: "efectivo" }}
          onSubmit={handleAddAbono}
          onClose={() => setAddingAbono(false)}
        />
      )}

      {mostrandoInspeccion && (
        <InspeccionForm
          idVehiculo={servicio.id_vehiculo}
          idServicio={servicio.id_servicio}
          inspeccionExistente={inspeccionActual}
          refacciones={refacciones}
          onGuardado={setInspeccionActual}
          puedeEditar={puedeEditarOrden && (!!inspeccionActual || hasPermission("servicios.crear"))}
          onClose={() => setMostrandoInspeccion(false)}
        />
      )}

      {verDomicilio && <DomicilioOrdenModal idServicio={servicio.id_servicio} nombreServicio={servicio.nombre_servicio} nombreTaller={datosTaller?.nombre_taller} onClose={() => setVerDomicilio(false)} onCambio={() => { cargarDomicilio(); load(); }} />}
      {verSeguimiento && <SeguimientoOrdenModal idServicio={servicio.id_servicio} onClose={() => setVerSeguimiento(false)} />}
      {verRecepcion && <RecepcionAutoModal idServicio={servicio.id_servicio} puedeEditar={puedeEditarOrden} onClose={() => setVerRecepcion(false)} />}

      {modalCierre && (
        <FinalizarOrdenModal
          servicio={servicio}
          notify={notify}
          onClose={() => setModalCierre(false)}
          onFinalizada={({ cambio, notificaciones }) => {
            setModalCierre(false);
            const avisos = [notificaciones?.push && "app", notificaciones?.correo && "correo", notificaciones?.chat && "chat"].filter(Boolean);
            notify(
              `Orden finalizada.${cambio > 0 ? ` Cambio a entregar: ${fmt(cambio)}.` : ""}${avisos.length ? ` Se avisó al cliente por ${avisos.join(", ")}.` : ""}`,
              "success"
            );
            load();
            descargarPdf("remision", "preview");
          }}
        />
      )}
      {cambioFecha && (
        <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && setCambioFecha(null)}>
          <form className="modal" role="dialog" aria-label="Motivo del cambio de fecha" onSubmit={confirmarCambioFecha} style={{ maxWidth: 440 }}>
            <h3 style={{ marginTop: 0 }}>Cambiar {cambioFecha.campo === "fecha_entrada_servicio" ? "fecha de entrada" : "fecha de salida"}</h3>
            <p style={{ fontSize: 13, color: "var(--ink-500)" }}>Nueva fecha: <b>{cambioFecha.valor || "(sin fecha)"}</b>. El cambio queda registrado con tu usuario, la hora del servidor y este motivo.</p>
            <div className="field">
              <label>Motivo del cambio *</label>
              <textarea rows={3} maxLength={300} autoFocus value={cambioFecha.motivo} onChange={(e) => setCambioFecha({ ...cambioFecha, motivo: e.target.value })} placeholder="Ej. El cliente dejó el auto un día antes y no se capturó" />
            </div>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setCambioFecha(null)}>Cancelar</button>
              <button type="submit" className="btn btn-primary">Guardar cambio</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
