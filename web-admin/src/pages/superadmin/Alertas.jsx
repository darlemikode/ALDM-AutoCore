import { useState } from "react";
import { api } from "../../api";
import { useUI } from "../../context/UIContext";
import { Cargando, useCargar } from "./comun";

function Estado({ ok, si = "Listo", no = "Sin configurar" }) {
  return <span className={`badge ${ok ? "badge-teal" : "badge-grey"}`}>{ok ? si : no}</span>;
}

/** Alertas del sistema: canales configurados en el servidor y envío de prueba. */
export default function Alertas() {
  const { notify } = useUI();
  const { datos: c, error, recargar } = useCargar(() => api.get("/superadmin/alertas"));
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  async function probar() {
    setEnviando(true);
    setResultado(null);
    try {
      const r = await api.post("/superadmin/alertas/prueba");
      setResultado(r);
      const ok = (r.whatsapp || []).some((w) => w.ok) || r.correo === true || r.push > 0;
      notify(ok ? "Prueba enviada. Revisa tu WhatsApp, correo o celular." : "No salió por ningún canal. Revisa la configuración.", ok ? "success" : "error");
      recargar?.();
    } catch (err) {
      notify(err.message, "error");
    } finally {
      setEnviando(false);
    }
  }

  if (!c) return <Cargando error={error} />;
  const nada = !c.whatsapp.configurado && !c.correo.configurado && !c.push.configurado;

  return (
    <div className="panel alertas-sa" style={{ maxWidth: 720 }}>
      <h2 style={{ marginTop: 0 }}>Alertas del sistema</h2>
      <p className="field-hint" style={{ marginTop: 0 }}>
        Avisos cuando producción se cae, se degrada o se recupera. Los manda el backend directamente, sin n8n.
      </p>

      <div className="alertas-canales">
        <div className="alertas-canal">
          <div><b>WhatsApp</b><div className="field-hint">
            {c.whatsapp.destinos.length ? `A ${c.whatsapp.destinos.join(", ")}` : "Sin números en ALERTA_WHATSAPP"}
            {!c.whatsapp.credenciales && " · faltan WHATSAPP_TOKEN y WHATSAPP_PHONE_ID"}
            {c.whatsapp.configurado && !c.whatsapp.plantilla && " · sin plantilla: solo llega si ese número escribió en las últimas 24 h"}
          </div></div>
          <Estado ok={c.whatsapp.configurado} />
        </div>
        <div className="alertas-canal">
          <div><b>Correo</b><div className="field-hint">{c.correo.configurado ? `A ${c.correo.destino}` : "Faltan SMTP_HOST, SMTP_USER, SMTP_PASSWORD y SMTP_FROM"}</div></div>
          <Estado ok={c.correo.configurado} />
        </div>
        <div className="alertas-canal">
          <div><b>Push (app Súper Admin)</b><div className="field-hint">{c.push.dispositivos} dispositivo(s) registrados</div></div>
          <Estado ok={c.push.configurado} />
        </div>
        <div className="alertas-canal">
          <div><b>Vigilante automático</b><div className="field-hint">Revisa la salud cada 2 min y avisa si cambia. Se enciende con SALUD_KEY, ALERTA_WHATSAPP o ALERTA_EMAIL.</div></div>
          <Estado ok={c.vigilante} si="Encendido" no="Apagado" />
        </div>
      </div>

      <button type="button" className="btn btn-primary" onClick={probar} disabled={enviando || nada}>
        {enviando ? "Enviando…" : "Enviar alerta de prueba"}
      </button>
      {nada && <div className="field-hint" style={{ marginTop: 8 }}>Configura al menos un canal en Azure (Variables de entorno) para probar.</div>}

      {resultado && (
        <ul className="alertas-resultado">
          {(resultado.whatsapp || []).map((w) => <li key={w.destino}>WhatsApp {w.destino}: {w.ok ? "✅ enviado" : "❌ no se envió"}{!w.ok && w.error && <div className="field-hint">{w.error}</div>}</li>)}
          {resultado.correo !== null && resultado.correo !== undefined && <li>Correo: {resultado.correo ? "✅ enviado" : "❌ no se envió"}</li>}
          <li>Push: {resultado.push > 0 ? `✅ ${resultado.push} dispositivo(s)` : "— sin dispositivos"}</li>
        </ul>
      )}
    </div>
  );
}
