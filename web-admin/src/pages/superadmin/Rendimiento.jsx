import { useState } from "react";
import { api } from "../../api";
import { useUI } from "../../context/UIContext";
import { Cargando, useCargar } from "./comun";

const PERIODOS = [[1, "1 h"], [24, "24 h"], [168, "7 días"], [720, "30 días"]];
const aFecha = (iso) => new Date(String(iso).endsWith("Z") ? iso : `${iso}Z`);
const fmtHora = (iso, paso) => aFecha(iso).toLocaleString("es-MX", paso >= 24 ? { day: "2-digit", month: "short" } : { hour: "2-digit", minute: "2-digit" });
const fmtFechaHora = (iso) => aFecha(iso).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const seg = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
const tono = (ms) => (ms >= 5000 ? "badge-red" : ms >= 2500 ? "badge-amber" : "badge-grey");

/** Peticiones de la API que tardaron más que el umbral: dónde se va el tiempo y si es la base. */
export default function Rendimiento() {
  const { confirmDialog, notify } = useUI();
  const [horas, setHoras] = useState(24);
  const { datos: d, error, recargar } = useCargar(() => api.get(`/superadmin/rendimiento?horas=${horas}`), [horas]);
  if (!d) return <Cargando error={error} />;

  const maxSerie = Math.max(1, ...d.serie.map((s) => s.n));
  const etiquetaCada = Math.max(1, Math.ceil(d.serie.length / 12));

  async function limpiar() {
    if (!(await confirmDialog("¿Borrar todo el registro de peticiones lentas? Úsalo después de corregir algo, para medir desde cero.", { danger: true, confirmar: "Sí, borrar" }))) return;
    try { const r = await api.del("/superadmin/rendimiento"); notify(`Se borraron ${r.borradas} registros.`, "success"); recargar(); }
    catch (err) { notify(err.message, "error"); }
  }

  const kpis = [
    ["Lentas en el periodo", d.total, d.total ? "warn" : "teal"],
    ["La más lenta", d.max_ms ? seg(d.max_ms) : "—", d.max_ms >= 5000 ? "red" : "petrol"],
    ["p95 últimos 5 min", d.ahora.req_5m ? seg(d.ahora.p95_ms) : "sin tráfico", "petrol"],
    ["Peticiones últimos 5 min", d.ahora.req_5m, "petrol"],
  ];

  return (
    <>
      <div className="sa-titulo-fila">
        <div className="sa-sub">Se registra toda petición que tarde más de <b>{seg(d.umbral_ms)}</b> (variable <code>LENTA_MS</code>), con cuántas consultas hizo a la base.</div>
        <div className="rend-periodos">
          {PERIODOS.map(([h, t]) => (
            <button key={h} type="button" className={"btn btn-sm " + (horas === h ? "btn-primary" : "btn-secondary")} onClick={() => setHoras(h)}>{t}</button>
          ))}
          <button type="button" className="btn btn-sm btn-secondary" onClick={recargar}>Actualizar</button>
        </div>
      </div>

      <div className="kpi-grid">
        {kpis.map(([etiqueta, valor, color]) => (
          <div key={etiqueta} className="kpi-card" style={{ borderLeftColor: `var(--${color}-600)` }}>
            <div className="kpi-label">{etiqueta}</div>
            <div className="kpi-value">{valor}</div>
          </div>
        ))}
      </div>

      <div className="panel">
        <h2 className="sa-titulo">Peticiones lentas por {d.paso_horas >= 24 ? "día" : "hora"}</h2>
        <div className="sa-grafica" role="img" aria-label="Número de peticiones lentas a lo largo del periodo">
          {d.serie.map((s, i) => (
            <div key={s.inicio} className="sa-grafica-col" title={`${fmtHora(s.inicio, d.paso_horas)}: ${s.n} lenta(s)${s.n ? `, máx. ${seg(s.max_ms)}` : ""}`}>
              <span className="sa-grafica-valor">{s.n || ""}</span>
              <div className="sa-grafica-riel">
                <div className={"sa-grafica-barra" + (s.max_ms >= 5000 ? " rend-barra-alta" : s.n ? " actual" : "")} style={{ height: `${s.n ? Math.max(4, (s.n / maxSerie) * 100) : 0}%` }} />
              </div>
              <span className="sa-grafica-mes">{i % etiquetaCada === 0 ? fmtHora(s.inicio, d.paso_horas) : ""}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <div className="sa-titulo-fila">
          <h2 className="sa-titulo">Dónde se va el tiempo</h2>
          <span className="sa-sub">Ordenado por tiempo total perdido. Muchas consultas o mucho tiempo en la base = optimizar la consulta; mucho en "Conexión" = se están abriendo conexiones nuevas; si nada de eso explica el tiempo, la petición esperó su turno en el servidor.</span>
        </div>
        <div className="sa-tabla">
          <table>
            <thead><tr><th>Ruta</th><th className="num">Veces</th><th className="num">Promedio</th><th className="num">Máximo</th><th className="num">Consultas</th><th className="num">En la base</th><th className="num" title="Tiempo abriendo conexiones nuevas a la base">Conexión</th><th className="num" title="Lo que no es base ni conexión: espera en fila o trabajo del servidor (PDF, contraseña, armar la respuesta)">Espera / servidor</th></tr></thead>
            <tbody>
              {d.rutas.map((r) => (
                <tr key={r.metodo + r.ruta}>
                  <td><span className="badge badge-grey">{r.metodo}</span> <code className="rend-ruta">{r.ruta}</code></td>
                  <td className="num">{r.veces}</td>
                  <td className="num"><span className={`badge ${tono(r.prom_ms)}`}>{seg(r.prom_ms)}</span></td>
                  <td className="num">{seg(r.max_ms)}</td>
                  <td className="num">{r.prom_consultas}</td>
                  <td className="num">{seg(r.prom_ms_bd)} <span className="sa-sub">({r.prom_ms ? Math.round((r.prom_ms_bd / r.prom_ms) * 100) : 0}%)</span></td>
                  <td className="num">{r.prom_ms_conexion ? seg(r.prom_ms_conexion) : "—"}</td>
                  <td className="num">{seg(Math.max(0, r.prom_ms - r.prom_ms_bd - r.prom_ms_conexion))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.rutas.length === 0 && <div className="empty-state">Sin peticiones lentas en este periodo.</div>}
        </div>
      </div>

      <div className="panel">
        <div className="sa-titulo-fila">
          <h2 className="sa-titulo">Últimas peticiones lentas</h2>
          {d.total > 0 && <button type="button" className="btn btn-sm btn-secondary" onClick={limpiar}>Borrar registro</button>}
        </div>
        <div className="sa-tabla">
          <table>
            <thead><tr><th>Fecha</th><th>Ruta</th><th className="num">Tiempo</th><th className="num">Consultas</th><th className="num">En la base</th><th className="num">Conexión</th><th>Taller</th></tr></thead>
            <tbody>
              {d.ultimas.map((p) => (
                <tr key={p.id}>
                  <td className="sa-sub">{fmtFechaHora(p.fecha)}</td>
                  <td><span className="badge badge-grey">{p.metodo}</span> <code className="rend-ruta">{p.ruta}</code>{p.status >= 400 && <span className="sa-sub"> · {p.status}</span>}</td>
                  <td className="num"><span className={`badge ${tono(p.ms)}`}>{seg(p.ms)}</span></td>
                  <td className="num">{p.consultas ?? "—"}</td>
                  <td className="num">{p.ms_bd != null ? seg(p.ms_bd) : "—"}</td>
                  <td className="num">{p.conexiones ? `${p.conexiones} · ${seg(p.ms_conexion)}` : "—"}</td>
                  <td className="sa-sub">{p.taller || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.ultimas.length === 0 && <div className="empty-state">Nada que mostrar.</div>}
        </div>
      </div>
    </>
  );
}
