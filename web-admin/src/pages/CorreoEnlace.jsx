import { useEffect, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import logoAldm from "../assets/logo-aldm.webp";
import { api } from "../api";
import FondoTaller from "../components/FondoTaller";
import "./login-nuevo.css";

// Página de los enlaces de cambio de correo. La acción se ejecuta solo con el clic (POST):
// los antivirus de correo que visitan el enlace no confirman ni revierten nada.
export default function CorreoEnlace() {
  const [params] = useSearchParams();
  const token = params.get("token") || "";
  const revertir = useLocation().pathname.includes("revertir");
  const [estado, setEstado] = useState(token ? "listo" : "invalido"); // listo | enviando | hecho | error | invalido
  const [mensaje, setMensaje] = useState("");

  useEffect(() => {
    const raiz = document.documentElement;
    const previo = raiz.getAttribute("data-theme");
    raiz.setAttribute("data-theme", "dark");
    return () => { if (previo) raiz.setAttribute("data-theme", previo); else raiz.removeAttribute("data-theme"); };
  }, []);

  async function ejecutar() {
    setEstado("enviando");
    try {
      const r = await api.post(`/auth/correo/${revertir ? "revertir" : "confirmar"}`, { token });
      setMensaje(r.detail);
      setEstado("hecho");
    } catch (err) {
      setMensaje(err.message);
      setEstado("error");
    }
  }

  return (
    <div className="login-screen lgn">
      <FondoTaller />
      <div className="login-main">
        <div className="lgn-logo"><img src={logoAldm} alt="ALDM AutoCore · Administración de talleres mecánicos" /></div>
        <div className="login-card">
          <div className="brand">{revertir ? "Proteger mi cuenta" : "Confirmar correo nuevo"}</div>
          {estado === "invalido" && <div className="recovery-msg">Este enlace no es válido.</div>}
          {(estado === "listo" || estado === "enviando") && (
            <>
              <div className="tagline">
                {revertir
                  ? "Si no pediste cambiar el correo de tu cuenta, da clic abajo: cancelamos el cambio (o regresamos tu correo), cerramos todas las sesiones y te mandamos un enlace para crear una contraseña nueva."
                  : "Da clic para que este correo quede como tu correo de acceso. Por seguridad se cerrarán tus sesiones abiertas."}
              </div>
              <button className="btn btn-entrar" style={{ width: "100%" }} disabled={estado === "enviando"} onClick={ejecutar}>
                {estado === "enviando" ? "Un momento…" : revertir ? "No fui yo: proteger mi cuenta" : "Confirmar mi correo"}
              </button>
            </>
          )}
          {estado === "hecho" && <div className="recovery-msg">{mensaje}</div>}
          {estado === "error" && <div className="error-text">{mensaje}</div>}
          {estado !== "listo" && estado !== "enviando" && <Link to="/login" className="btn-link">← Ir a iniciar sesión</Link>}
        </div>
      </div>
    </div>
  );
}
