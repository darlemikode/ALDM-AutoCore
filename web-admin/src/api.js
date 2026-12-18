const TOKEN_KEY = "sm_token";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  cacheGet.clear(); // otra sesión u otro taller: nada de lo guardado le pertenece
}

// --- Menos peticiones --------------------------------------------------------
// Catálogos que casi nunca cambian: se guardan unos minutos en memoria para no pedirlos en cada pantalla.
// Cualquier alta/edición/baja sobre el mismo catálogo borra su copia. Además, si la misma consulta
// ya está en vuelo, se reutiliza en lugar de repetirla.
const CATALOGOS = [
  "/vehiculos-marcas/", "/vehiculos-modelos/", "/refacciones-marcas/", "/refacciones-categorias/", "/colores-vehiculos/", "/vehiculos/catalogos",
  "/tipos-servicio/", "/estados/", "/ciudades/", "/paises/",
  // Lo que pide cada orden al abrirse y casi no cambia: antes se volvía a bajar completo en cada orden
  "/refacciones/", "/empleados/", "/comisiones/", "/configuracion-taller/", "/servicios/etapas-disponibles",
];
// Escrituras que mueven el stock: borran también la copia del catálogo de refacciones
const MUEVEN_STOCK = /^\/(servicios|inventario|inventario-refacciones|proveedores)\//;
const VIGENCIA_MS = 5 * 60 * 1000;
const enVueloGet = new Map(); // GET sin caché: solo evita duplicados simultáneos
const cacheGet = new Map(); // ruta -> { t, datos } | { enVuelo }
const base = (path) => path.split("?")[0];
const esCatalogo = (path) => CATALOGOS.includes(base(path));
const copia = (d) => (typeof structuredClone === "function" ? structuredClone(d) : JSON.parse(JSON.stringify(d)));
function invalidar(path) {
  const b = base(path).replace(/\/\d+\/?$/, "/");
  // El paquete de catálogos de vehículos junta marcas, modelos y colores
  if (/^\/(vehiculos-marcas|vehiculos-modelos|colores-vehiculos)\//.test(b)) cacheGet.delete("/vehiculos/catalogos");
  if (MUEVEN_STOCK.test(b)) cacheGet.delete("/refacciones/");
  for (const k of cacheGet.keys()) if (base(k).startsWith(b)) cacheGet.delete(k);
}
async function request(path, { method = "GET", body, isForm = false } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (body && !isForm) headers["Content-Type"] = "application/json";

  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });

  if (res.status === 204) return null;

  let data = null;
  try {
    data = await res.json();
  } catch {
    // sin cuerpo de respuesta
  }

  if (!res.ok) {
    if (res.status === 401) {
      // Si el token ya cambió desde que salió esta petición (p. ej. se
      // acaba de cambiar la contraseña y esta era una petición vieja que
      // seguía en vuelo), este 401 es de esa petición vieja: no hay que
      // cerrar la sesión nueva por ella.
      if (getToken() === token && !window.location.pathname.startsWith("/seguimiento/")) {
        setToken(null);
        window.location.href = "/login";
      }
    }
    const message = data?.detail || "Ocurrió un error inesperado";
    const error = new Error(typeof message === "string" ? message : JSON.stringify(message));
    error.status = res.status;
    throw error;
  }
  return data;
}

function pedirConCache(path) {
  // Solo los catálogos (listas chicas) pasan por el caché; todo lo demás va directo, sin copiar nada
  if (!esCatalogo(path)) {
    // Misma consulta ya en vuelo (p. ej. dos componentes pidiendo lo mismo a la vez): se comparte la respuesta
    const vuelo = enVueloGet.get(path);
    if (vuelo) return vuelo.then(copia);
    const p = request(path);
    enVueloGet.set(path, p);
    p.then(() => enVueloGet.delete(path), () => enVueloGet.delete(path));
    return p.then(copia);
  }
  const guardado = cacheGet.get(path);
  if (guardado?.enVuelo) return guardado.enVuelo.then(copia);
  if (guardado && Date.now() - guardado.t < VIGENCIA_MS) return Promise.resolve(copia(guardado.datos));
  const promesa = request(path);
  cacheGet.set(path, { enVuelo: promesa, t: 0 });
  return promesa.then(
    (datos) => {
      // Un catálogo vacío no se guarda: así un fallo momentáneo no deja las listas vacías 5 minutos
      const vacio = Array.isArray(datos) ? datos.length === 0 : !!datos && typeof datos === "object" && Object.values(datos).every((v) => Array.isArray(v) && v.length === 0);
      if (vacio) cacheGet.delete(path); else cacheGet.set(path, { t: Date.now(), datos: copia(datos) });
      return datos;
    },
    (err) => { cacheGet.delete(path); throw err; },
  );
}

const escribir = (path, opciones) => request(path, opciones).finally(() => invalidar(path));

export const api = {
  get: (path) => pedirConCache(path),
  post: (path, body) => escribir(path, { method: "POST", body }),
  postForm: (path, formData) => escribir(path, { method: "POST", body: formData, isForm: true }),
  put: (path, body) => escribir(path, { method: "PUT", body }),
  del: (path) => escribir(path, { method: "DELETE" }),
};

export async function login(username, password, codigo2fa) {
  const form = new URLSearchParams();
  form.set("username", username);
  form.set("password", password);
  const res = await fetch("/api/auth/login", { method: "POST", body: form, headers: codigo2fa ? { "X-Codigo-2FA": codigo2fa } : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // sin cuerpo de respuesta (ej. el servidor se reinició a medio camino)
  }
  if (!res.ok || !data?.access_token) {
    const err = new Error(data?.detail || "No se pudo iniciar sesión. Intenta de nuevo.");
    if (res.status === 428) err.requiere2fa = true; // súper admin con verificación en dos pasos
    throw err;
  }
  setToken(data.access_token);
  return data;
}
