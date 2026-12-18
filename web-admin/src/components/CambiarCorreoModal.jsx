import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { Icono } from "./Icono";
import { useAuth } from "../context/AuthContext";

/** Cambio seguro del correo de acceso: pide la contraseña actual y manda un enlace al
 *  correo nuevo; el correo anterior recibe un aviso con opción de cancelar o revertir. */
export default function CambiarCorreoModal({ onClose }) {
  const { user } = useAuth();
  const [estado, setEstado] = useState(null);
  const [correo, setCorreo] = useState("");
  const [password, setPassword] = useState("");
  const [codigo, setCodigo] = useState("");
  const [error, setError] = useState("");
  const [enviado, setEnviado] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => { api.get("/auth/correo/pendiente").then(setEstado).catch(() => setEstado({})); }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      const r = await api.post("/auth/correo/solicitar", { correo_nuevo: correo.trim(), password, codigo: codigo.trim() || null });
      setEnviado(r.detail);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <button type="button" className="x-cerrar" title="Cerrar" aria-label="Cerrar" onClick={onClose}><Icono nombre="close" size={20} /></button>
        <h2>Cambiar correo de acceso</h2>
        {enviado ? (
          <>
            <p>{enviado}</p>
            <p className="field-hint">Abre el enlace desde el correo nuevo para terminar. A tu correo actual le llegó un aviso por si no fuiste tú.</p>
            <div className="modal-actions"><button type="button" className="btn btn-primary" onClick={onClose}>Entendido</button></div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <p className="field-hint" style={{ marginTop: 0 }}>
              Correo actual: <b>{estado?.correo_actual || user?.correo || "—"}</b>
              {estado?.pendiente && <><br />Hay un cambio pendiente a <b>{estado.pendiente}</b>; si pides otro, el anterior se cancela.</>}
            </p>
            <div className="field-stack">
              <div className="field">
                <label>Correo nuevo</label>
                <input type="email" required autoFocus value={correo} onChange={(e) => setCorreo(e.target.value)} maxLength={120} />
              </div>
              <div className="field">
                <label>Contraseña actual</label>
                <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
              </div>
              {user?.es_superadmin && (
                <div className="field">
                  <label>Código de verificación (si tienes activa la verificación en dos pasos)</label>
                  <input inputMode="numeric" maxLength={6} value={codigo} onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))} />
                </div>
              )}
            </div>
            <p className="field-hint">Por seguridad, el correo cambia hasta que lo confirmes desde el correo nuevo, y se cerrarán todas tus sesiones.</p>
            {error && <div className="error-text">{error}</div>}
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={onClose}>Cancelar</button>
              <button type="submit" className="btn btn-primary" disabled={saving || !correo || !password}>{saving ? "Enviando…" : "Enviar enlace"}</button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body
  );
}
