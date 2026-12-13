import { IconoAuto } from "../components/Icono";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import IconoModulo from "../components/IconoModulo";
import { ListaAtajos } from "../components/Atajos";
import { AYUDA, abrirTutorial, vistosSesion } from "../tutoriales/catalogo";
import {
  AVISOS, avisoOmitido, escucharAvisos, escucharSidebar, escucharTema, omitirAviso,
  setSidebarCompacta, setTemaOscuro, sidebarCompactaActiva, temaOscuroActivo,
  atajosActivos, escucharAtajos, setAtajosActivos,
} from "../preferencias";

// Mismo ciclo de acentos que Catálogos generales / Roles.
const COLORES = ["petrol", "teal", "warn", "violet", "blue"];
function acentoDe(indice) {
  const c = COLORES[indice % COLORES.length];
  return { "--acc": `var(--${c}-600)`, "--acc-soft": `var(--${c}-100)` };
}

export default function ConfiguracionInicio() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, hasPermission, estadoSuscripcion } = useAuth();
  const tieneMod = (m) => !estadoSuscripcion?.modulos || estadoSuscripcion.modulos.includes(m);
  const refAyuda = useRef(null);

  const [ayudaAbierta, setAyudaAbierta] = useState(location.hash === "#ayuda");
  const [abiertos, setAbiertos] = useState(() => new Set());
  const alternarModulo = (m) => setAbiertos((prev) => { const n = new Set(prev); if (n.has(m)) n.delete(m); else n.add(m); return n; });

  // «?» lleva aquí: se abre directo la pestaña Ayuda
  useEffect(() => {
    if (location.hash !== "#ayuda") return undefined;
    setAyudaAbierta(true);
    const t = setTimeout(() => refAyuda.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 120);
    return () => clearTimeout(t);
  }, [location.hash, location.key]);

  const vistos = new Set([...(user?.tutoriales_vistos || []), ...vistosSesion]);
  const ayuda = AYUDA
    .filter((m) => !m.permiso || hasPermission(m.permiso))
    .map((m) => ({ ...m, tutoriales: m.tutoriales.filter((t) => (!t.permiso || hasPermission(t.permiso)) && (!t.modulo || tieneMod(t.modulo)) && (!t.soloSuperadmin || user?.es_superadmin)) }))
    .filter((m) => m.tutoriales.length > 0);

  const [temaOscuro, setTemaOscuroLocal] = useState(temaOscuroActivo);
  const [sidebarCompacta, setSidebarCompactaLocal] = useState(sidebarCompactaActiva);
  const [, refrescarAvisos] = useState(0);
  useEffect(() => escucharTema(() => setTemaOscuroLocal(temaOscuroActivo())), []);
  useEffect(() => escucharSidebar(() => setSidebarCompactaLocal(sidebarCompactaActiva())), []);
  const [atajos, setAtajosLocal] = useState(atajosActivos);
  useEffect(() => escucharAtajos(() => setAtajosLocal(atajosActivos())), []);
  useEffect(() => escucharAvisos(() => refrescarAvisos((n) => n + 1)), []);

  const puedeConfigurar = hasPermission("configuracion.editar");
  const puedeVerUsuarios = hasPermission("usuarios.ver");
  const puedeVerRoles = hasPermission("roles.ver");
  const puedeVerEmpleados = hasPermission("empleados.ver");
  const puedeVerCatalogos = hasPermission("catalogos.ver");

  const GRUPOS = [
    {
      grupo: "Taller y facturación",
      items: [
        puedeConfigurar && { to: "/configuracion-taller", icono: "🏢", label: "Datos del taller", descripcion: "Nombre, logo, dirección y datos fiscales de la empresa." },
        puedeConfigurar && { to: "/suscripcion", icono: "⭐", label: "Suscripción", descripcion: "Tu paquete, vencimiento, pagos y módulos adicionales." },
        puedeConfigurar && { to: "/integraciones", icono: "🔌", label: "Integraciones", descripcion: "Llaves de API para herramientas externas." },
        puedeConfigurar && tieneMod("comisiones") && { to: "/comisiones", icono: "💳", label: "Comisiones", descripcion: "Porcentajes que gana cada técnico o vendedor por servicio." },
      ].filter(Boolean),
    },
    {
      grupo: "Catálogos",
      items: [
        puedeVerCatalogos && { to: "/catalogos", icono: "📚", label: "Catálogos generales", descripcion: "Listas usadas en clientes, vehículos y refacciones." },
      ].filter(Boolean),
    },
    {
      grupo: "Personal y accesos",
      items: [
        puedeVerEmpleados && { to: "/empleados", icono: "👷", label: "Empleados", descripcion: "Técnicos y personal del taller." },
        puedeVerUsuarios && { to: "/usuarios", icono: "👤", label: "Usuarios", descripcion: "Cuentas con acceso al sistema." },
        puedeVerUsuarios && { to: "/asignacion-roles", icono: "🔗", label: "Asignación de roles", descripcion: "Qué rol tiene cada usuario." },
        puedeVerRoles && { to: "/roles", icono: "🛡️", label: "Roles y permisos", descripcion: "Qué puede hacer cada rol dentro del sistema." },
      ].filter(Boolean),
    },
    {
      grupo: "Sistema",
      items: [
      ],
    },
  ].filter((g) => g.items.length > 0);

  let indiceGlobal = -1;

  const apariencia = [
    {
      clave: "tema",
      icono: "🌙",
      label: "Tema oscuro",
      descripcion: "Cambia los colores de todo el sistema a modo oscuro.",
      activo: temaOscuro,
      onChange: (v) => setTemaOscuro(v),
    },
    {
      clave: "sidebar",
      icono: "◧",
      label: "Barra lateral compacta",
      descripcion: "Muestra el menú lateral angosto, solo con íconos.",
      activo: sidebarCompacta,
      onChange: (v) => setSidebarCompacta(v),
    },
    {
      clave: "atajos",
      icono: "⌨️",
      label: "Atajos de teclado",
      descripcion: "Moverte por el sistema con el teclado (Alt + letra). Alt + ? muestra la lista.",
      activo: atajos,
      onChange: (v) => setAtajosActivos(v),
    },
  ];

  const avisos = Object.entries(AVISOS).map(([clave, texto]) => ({
    clave,
    icono: "🔔",
    label: texto,
    descripcion: "Encendido: se vuelve a preguntar. Apagado: no se vuelve a preguntar.",
    activo: !avisoOmitido(clave),
    onChange: (v) => omitirAviso(clave, !v),
  }));

  const totalAyuda = ayuda.reduce((n, m) => n + m.tutoriales.length, 0);

  const filaToggle = (item, acc) => (
    <button
      type="button" key={item.clave} role="switch" aria-checked={item.activo}
      className="cfg2-fila cfg2-fila-toggle" style={acc}
      onClick={() => item.onChange(!item.activo)}
      title={AVISOS[item.clave] ? "Desmarcado = no se vuelve a preguntar" : undefined}
    >
      <span className="cfg2-icono"><IconoAuto valor={item.icono} size={18} /></span>
      <span className="cfg2-info">
        <span className="cfg2-nombre">{item.label}</span>
        <span className="cfg2-desc">{item.descripcion}</span>
      </span>
      <span className={`cfg-inicio-switch ${item.activo ? "on" : ""}`} aria-hidden="true"><span /></span>
    </button>
  );

  return (
    <>
      <div className="page-header">
        <div>
          <h1><IconoModulo ruta="/configuracion" /> Configuración</h1>
          <div className="subtitle">Ajustes del taller, catálogos, personal y accesos</div>
        </div>
      </div>

      <div className="cfg3">
        {GRUPOS.map((g) => (
          <details key={g.grupo} className="cfg3-seccion" open>
            <summary className="cfg3-titulo"><span>{g.grupo}</span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
            <div className="cfg2-panel">
              <div className="cfg2-filas">
                {g.items.map((item) => {
                  indiceGlobal += 1;
                  return (
                    <button type="button" key={item.to} className="cfg2-fila" style={acentoDe(indiceGlobal)} onClick={() => navigate(item.to)}>
                      <span className="cfg2-icono"><IconoAuto valor={item.icono} size={18} /></span>
                      <span className="cfg2-info">
                        <span className="cfg2-nombre">{item.label}</span>
                        <span className="cfg2-desc">{item.descripcion}</span>
                      </span>
                      <span className="cfg2-flecha" aria-hidden="true">›</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </details>
        ))}

        <details className="cfg3-seccion" open>
          <summary className="cfg3-titulo"><span>Preferencias</span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
          <div className="cfg2-panel">
            <div className="cfg2-filas">{apariencia.map((item) => filaToggle(item, { "--acc": "var(--teal-600)", "--acc-soft": "var(--teal-100)" }))}</div>
          </div>
          {avisos.length > 0 && (
            <details className="cfg3-plegable">
              <summary><span>Avisos de confirmación</span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
              <div className="cfg2-filas">{avisos.map((item) => filaToggle(item, { "--acc": "var(--warn-600)", "--acc-soft": "var(--warn-100)" }))}</div>
            </details>
          )}
        </details>

        <details className="cfg3-seccion" id="ayuda" ref={refAyuda} open>
          <summary className="cfg3-titulo"><span>Ayuda</span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
          <details className="cfg3-plegable" open={ayudaAbierta} onToggle={(e) => setAyudaAbierta(e.currentTarget.open)}>
            <summary><span>Tutoriales paso a paso <small>{totalAyuda}</small></span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
            <div className="cfg2-ayuda">
              <div className="cfg2-acordeon">
                {ayuda.map((m) => {
                  const listos = m.tutoriales.filter((t) => t.pasos).length;
                  const abierto = abiertos.has(m.modulo);
                  return (
                    <div key={m.modulo} className={`cfg2-modulo${abierto ? " abierto" : ""}`}>
                      <button type="button" className="cfg2-modulo-cabeza" aria-expanded={abierto} onClick={() => alternarModulo(m.modulo)}>
                        <span className="cfg2-icono"><IconoAuto valor={m.icono} size={18} /></span>
                        <span className="cfg2-nombre">{m.modulo}</span>
                        <span className="cfg2-cuenta">{listos} de {m.tutoriales.length} listos</span>
                        <span className="cfg2-chevron" aria-hidden="true">▾</span>
                      </button>
                      {abierto && (
                        <ul className="cfg2-tutoriales">
                          {m.tutoriales.map((t) => (
                            <li key={t.clave} className={"cfg2-tutorial" + (t.pasos ? "" : " pronto")}>
                              <div className="cfg2-info">
                                <span className="cfg2-nombre">{t.titulo}{vistos.has(t.clave) && t.pasos ? <span className="cfg2-visto"> · Visto ✓</span> : null}</span>
                                <span className="cfg2-desc">{t.desc}</span>
                              </div>
                              {t.pasos
                                ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => abrirTutorial(t.clave)}>Ver</button>
                                : <span className="cfg2-pronto">Próximamente</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </details>
          <details className="cfg3-plegable">
            <summary><span>Atajos de teclado</span><span className="cfg3-chevron" aria-hidden="true">▾</span></summary>
            <div className="cfg2-atajos"><ListaAtajos /></div>
          </details>
        </details>
      </div>
    </>
  );
}
