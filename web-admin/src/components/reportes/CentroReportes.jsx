import { useEffect, useState } from "react";
import { ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, LabelList } from "recharts";
import { api } from "../../api";
import SelectorFecha from "../SelectorFecha";

const fmtDinero = (n) => (n == null ? "—" : `$${Number(n).toLocaleString("es-MX", { maximumFractionDigits: 0 })}`);
const fmtNum = (n) => (n == null ? "—" : Number(n).toLocaleString("es-MX"));
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const PERIODOS = [
  ["mes", "Este mes", (h) => new Date(h.getFullYear(), h.getMonth(), 1)],
  ["3m", "3 meses", (h) => new Date(h.getFullYear(), h.getMonth() - 2, 1)],
  ["anio", "Este año", (h) => new Date(h.getFullYear(), 0, 1)],
  ["12m", "12 meses", (h) => new Date(h.getFullYear(), h.getMonth() - 11, 1)],
  ["todo", "Todo", () => null],
];
const rangoDe = (clave) => {
  const hoy = new Date();
  const inicio = PERIODOS.find(([k]) => k === clave)[2](hoy);
  return { desde: inicio ? iso(inicio) : "", hasta: inicio ? iso(hoy) : "" };
};

// CSV con BOM: Excel lo abre con acentos correctos
function exportar(nombre, columnas, filas) {
  const celda = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const texto = [columnas.map(([, t]) => celda(t)).join(","), ...filas.map((f) => columnas.map(([k]) => celda(f[k])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff" + texto], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `${nombre}.csv` });
  a.click();
  URL.revokeObjectURL(url);
}

function Barras({ filas, valor, etiqueta, sub, onClick, activo }) {
  const max = Math.max(1, ...filas.map((f) => f[valor] || 0));
  return (
    <div className="rep-barras">
      {filas.map((f) => (
        <button type="button" key={f[etiqueta]} className={`rep-barra-fila${activo === f[etiqueta] ? " activo" : ""}`} onClick={onClick ? () => onClick(f) : undefined} disabled={!onClick}>
          <span className="rep-barra-nombre" title={f[etiqueta]}>{f[etiqueta]}</span>
          <span className="rep-barra-riel"><span style={{ width: `${Math.max(2, ((f[valor] || 0) / max) * 100)}%` }} /></span>
          <span className="rep-barra-valor">{fmtNum(f[valor])}{sub && <small>{sub(f)}</small>}</span>
        </button>
      ))}
      {filas.length === 0 && <div className="empty-state">Sin datos en este periodo.</div>}
    </div>
  );
}

/** Reportes del taller (fase 1: vehículos y servicios). Los montos solo salen con el permiso reportes.ver_montos. */
export default function CentroReportes() {
  const [periodo, setPeriodo] = useState("12m");
  const [rango, setRango] = useState(() => rangoDe("12m"));
  const [categoria, setCategoria] = useState("");
  const [idEmpleado, setIdEmpleado] = useState("");
  const [empleados, setEmpleados] = useState([]);
  const [pestana, setPestana] = useState("vehiculos");
  const [marcaAbierta, setMarcaAbierta] = useState(null);
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => { api.get("/empleados/").then((e) => setEmpleados(e.filter((x) => x.activo !== false))).catch(() => {}); }, []);
  useEffect(() => {
    const p = new URLSearchParams(Object.entries({ desde: rango.desde, hasta: rango.hasta, categoria, id_empleado: idEmpleado }).filter(([, v]) => v));
    setCargando(true);
    api.get(`/reportes/resumen${p.toString() ? `?${p}` : ""}`)
      .then((r) => { setD(r); setError(""); })
      .catch((e) => setError(e.message))
      .finally(() => setCargando(false));
  }, [rango, categoria, idEmpleado]);

  const elegirPeriodo = (clave) => { setPeriodo(clave); setRango(rangoDe(clave)); };
  const cambiarFecha = (cambios) => { setPeriodo(""); setRango((r) => ({ ...r, ...cambios })); };
  if (error && !d) return <div className="panel"><div className="error-text">{error}</div></div>;
  if (!d) return <div className="panel"><div className="empty-state">Cargando reportes…</div></div>;

  const k = d.kpis;
  const m = d.montos;
  const marca = d.vehiculos.por_marca.find((x) => x.marca === marcaAbierta);
  const kpis = [
    ["Órdenes", fmtNum(k.ordenes)], ["Vehículos atendidos", fmtNum(k.vehiculos)], ["Clientes", fmtNum(k.clientes)],
    ["Días promedio en taller", k.dias_promedio ?? "—"], ["Km promedio al entrar", fmtNum(k.km_promedio)],
    ...(m ? [["Ingresos", fmtDinero(k.ingresos)], ["Ticket promedio", fmtDinero(k.ticket_promedio)], ["Mano de obra", fmtDinero(k.mano_obra)], ["Refacciones", fmtDinero(k.refacciones)]] : []),
  ];

  function exportarPestana() {
    if (pestana === "vehiculos") {
      const filas = d.vehiculos.por_marca.flatMap((x) => x.modelos.map((md) => ({ marca: x.marca, modelo: md.modelo, vehiculos: md.vehiculos, ordenes: md.ordenes, ingresos: md.ingresos })));
      exportar("vehiculos_por_marca_modelo", [["marca", "Marca"], ["modelo", "Modelo"], ["vehiculos", "Vehículos"], ["ordenes", "Órdenes"], ...(m ? [["ingresos", "Ingresos"]] : [])], filas);
    } else {
      exportar("refacciones_por_categoria", [["categoria", "Categoría"], ["ordenes", "Órdenes"], ["piezas", "Piezas"], ["conceptos", "Conceptos"], ["dias_promedio", "Días promedio en taller"], ["garantias", "Garantías"], ...(m ? [["importe", "Importe"]] : [])], d.refacciones.por_categoria);
    }
  }

  return (
    <section className={`rep${cargando ? " rep-cargando" : ""}`}>
      <div className="rep-cabecera">
        <h2 className="graf-titulo">Reportes del taller</h2>
        <div className="graf-sub">Por fecha de entrada de la orden · sin canceladas{m ? "" : " · sin montos (tu rol no los incluye)"}</div>
      </div>

      <div className="rep-filtros">
        <div className="rep-filtro rep-filtro-periodo">
          <label>Periodo</label>
          <div className="rep-periodos">
            {PERIODOS.map(([clave, texto]) => (
              <button key={clave} type="button" className={`chip-rango${periodo === clave ? " activo" : ""}`} onClick={() => elegirPeriodo(clave)}>{texto}</button>
            ))}
          </div>
        </div>
        <div className="rep-filtro">
          <label>Desde</label>
          <SelectorFecha value={rango.desde} max={rango.hasta || undefined} placeholder="dd/mm/aaaa" onChange={(v) => cambiarFecha({ desde: v || "" })} />
        </div>
        <div className="rep-filtro">
          <label>Hasta</label>
          <SelectorFecha value={rango.hasta} min={rango.desde || undefined} placeholder="dd/mm/aaaa" onChange={(v) => cambiarFecha({ hasta: v || "" })} />
        </div>
        <div className="rep-filtro">
          <label>Categoría de refacción</label>
          <select value={categoria} onChange={(e) => setCategoria(e.target.value)}>
            <option value="">Todas</option>
            {d.categorias.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="rep-filtro">
          <label>Responsable</label>
          <select value={idEmpleado} onChange={(e) => setIdEmpleado(e.target.value)}>
            <option value="">Todos</option>
            {empleados.map((e) => <option key={e.id_empleado} value={e.id_empleado}>{`${e.nombre} ${e.paterno || ""}`.trim()}</option>)}
          </select>
        </div>
      </div>

      <div className="rep-kpis">
        {kpis.map(([t, v]) => <div key={t} className="rep-kpi"><div className="rep-kpi-t">{t}</div><div className="rep-kpi-v">{v}</div></div>)}
      </div>

      <div className="panel">
        <h3 className="rep-titulo">Órdenes por mes{m ? " e ingresos" : ""}</h3>
        <ResponsiveContainer width="100%" height={240}>
          <ComposedChart data={d.por_mes} margin={{ top: 22, right: 10, left: 10, bottom: 0 }}>
            <XAxis dataKey="etiqueta" tick={{ fontSize: 12, fill: "currentColor" }} axisLine={false} tickLine={false} />
            <YAxis yAxisId="o" hide />
            {m && <YAxis yAxisId="i" hide orientation="right" />}
            <Tooltip formatter={(v, n) => (n === "Ingresos" ? fmtDinero(v) : v)} contentStyle={{ background: "#17191D", border: 0, borderRadius: 6, color: "#E5E7EB" }} />
            <Bar yAxisId="o" dataKey="ordenes" name="Órdenes" fill="var(--petrol-500, #2563EB)" radius={[6, 6, 0, 0]} maxBarSize={56}>
              <LabelList dataKey="ordenes" position="top" style={{ fontSize: 12, fontWeight: 700, fill: "currentColor" }} />
            </Bar>
            {m && <Line yAxisId="i" type="monotone" dataKey="ingresos" name="Ingresos" stroke="#16845B" strokeWidth={3} dot={false} />}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="rep-pestanas" role="tablist">
        {[["vehiculos", "Vehículos"], ["refacciones", "Qué se hace (refacciones)"]].map(([clave, texto]) => (
          <button key={clave} type="button" role="tab" aria-selected={pestana === clave} className={`rep-pestana${pestana === clave ? " activa" : ""}`} onClick={() => setPestana(clave)}>{texto}</button>
        ))}
        <button type="button" className="btn btn-secondary btn-sm rep-exportar" onClick={exportarPestana}>Exportar a Excel</button>
      </div>

      {pestana === "vehiculos" ? (
        <div className="rep-grid">
          <div className="panel">
            <h3 className="rep-titulo">Por marca</h3>
            <div className="graf-sub">Toca una marca para ver sus modelos · número de órdenes</div>
            <Barras filas={d.vehiculos.por_marca.slice(0, 15)} valor="ordenes" etiqueta="marca" activo={marcaAbierta}
              sub={(f) => ` · ${fmtNum(f.vehiculos)} veh.${m ? ` · ${fmtDinero(f.ingresos)}` : ""}`}
              onClick={(f) => setMarcaAbierta((x) => (x === f.marca ? null : f.marca))} />
          </div>
          <div className="panel">
            <h3 className="rep-titulo">{marca ? `Modelos de ${marca.marca}` : "Por año del vehículo"}</h3>
            <div className="graf-sub">{marca ? "Órdenes por modelo" : "Qué tan nuevos son los autos que atiendes"}</div>
            {marca
              ? <Barras filas={marca.modelos} valor="ordenes" etiqueta="modelo" sub={(f) => ` · ${fmtNum(f.vehiculos)} veh.${m ? ` · ${fmtDinero(f.ingresos)}` : ""}`} />
              : <Barras filas={d.vehiculos.por_anio} valor="ordenes" etiqueta="anio" sub={(f) => ` · ${fmtNum(f.vehiculos)} veh.`} />}
          </div>
          <div className="panel rep-ancho">
            <h3 className="rep-titulo">Vehículos que más regresan</h3>
            <div className="sa-tabla">
              <table>
                <thead><tr><th>Vehículo</th><th>Placas</th><th>Cliente</th><th className="num">Visitas</th>{m && <th className="num">Gasto</th>}<th>Última</th></tr></thead>
                <tbody>
                  {d.vehiculos.top.map((v) => (
                    <tr key={v.id_vehiculo}>
                      <td>{v.vehiculo}</td><td className="mono">{v.placas || "—"}</td><td>{v.cliente || "—"}</td>
                      <td className="num">{v.visitas}</td>{m && <td className="num">{fmtDinero(v.gasto)}</td>}
                      <td className="sa-sub">{v.ultima ? new Date(v.ultima).toLocaleDateString("es-MX") : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {d.vehiculos.top.length === 0 && <div className="empty-state">Sin datos en este periodo.</div>}
            </div>
          </div>
        </div>
      ) : (
        <div className="rep-grid">
          <div className="panel">
            <h3 className="rep-titulo">Por categoría de refacción</h3>
            <div className="graf-sub">En cuántas órdenes se usó cada categoría</div>
            <Barras filas={d.refacciones.por_categoria} valor="ordenes" etiqueta="categoria"
              sub={(f) => ` · ${fmtNum(f.piezas)} pzas${m ? ` · ${fmtDinero(f.importe)}` : ""}`}
              onClick={(f) => setCategoria((x) => (x === f.categoria ? "" : f.categoria))} activo={categoria} />
          </div>
          <div className="panel">
            <h3 className="rep-titulo">Qué se le hace a cada marca</h3>
            <div className="graf-sub">Marca + categoría más frecuentes: sirve para decidir qué tener en stock</div>
            <Barras filas={d.refacciones.marca_categoria.map((x) => ({ ...x, nombre: `${x.marca} · ${x.categoria}` }))} valor="ordenes" etiqueta="nombre" />
          </div>
          <div className="panel rep-ancho">
            <h3 className="rep-titulo">Refacciones más usadas</h3>
            <div className="sa-tabla">
              <table>
                <thead><tr><th>Refacción</th><th>Categoría</th><th className="num">Piezas</th><th className="num">Órdenes</th>{m && <th className="num">Importe</th>}</tr></thead>
                <tbody>
                  {d.refacciones.top.map((r) => (
                    <tr key={r.refaccion}>
                      <td>{r.refaccion}</td><td className="sa-sub">{r.categoria}</td>
                      <td className="num">{fmtNum(r.piezas)}</td><td className="num">{r.ordenes}</td>
                      {m && <td className="num">{fmtDinero(r.importe)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
              {d.refacciones.top.length === 0 && <div className="empty-state">Sin refacciones en este periodo.</div>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
