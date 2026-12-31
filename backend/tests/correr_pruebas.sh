#!/usr/bin/env bash
# Corre todas las pruebas del backend contra una base SQLite NUEVA y temporal (nunca la real).
# La usa GitHub Actions antes de desplegar; también sirve en tu Mac:
#   cd backend && bash tests/correr_pruebas.sh            (usa venv/bin/python si existe)
# Sale con código distinto de 0 si algo falla.
set -u
cd "$(dirname "$0")/.."
PY="${PYTHON:-$( [ -x venv/bin/python ] && echo venv/bin/python || echo python )}"
TMP="$(mktemp -d)"
: > "$TMP/vacio.env"  # para que NO se lea backend/.env (con la base y llaves reales)
export ENV_FILE="$TMP/vacio.env"
export DATABASE_URL="sqlite:///$TMP/pruebas.db"
export SECRET_KEY="pruebas-ci-$(date +%s)-clave-larga-solo-para-pruebas"
export ADMIN_USERNAME=admin ADMIN_PASSWORD="Pruebas-CI-2026"
export UPLOADS_DIR="$TMP/uploads"
export RATE_LIMIT_DESACTIVADO=1  # las pruebas hacen muchos logins seguidos desde la misma IP
PUERTO=8001

echo "== Revisión de código"
"$PY" tests/verificar_codigo.py || exit 1

echo "== Levantando el servidor de pruebas en el puerto $PUERTO"
"$PY" -m uvicorn app.main:app --port $PUERTO > "$TMP/servidor.log" 2>&1 &
SERVIDOR=$!
trap 'kill $SERVIDOR 2>/dev/null; rm -rf "$TMP"' EXIT
for _ in $(seq 1 90); do
  curl -s -o /dev/null "http://127.0.0.1:$PUERTO/api/auth/me" && break
  kill -0 $SERVIDOR 2>/dev/null || { echo "El servidor no arrancó:"; tail -40 "$TMP/servidor.log"; exit 1; }
  sleep 2
done

FALLO=0
for prueba in pruebas_integrales pruebas_multitaller pruebas_seguimiento; do
  echo; echo "== $prueba"
  "$PY" "tests/$prueba.py" --url "http://127.0.0.1:$PUERTO/api" --password "$ADMIN_PASSWORD" > "$TMP/$prueba.log" 2>&1 && tail -2 "$TMP/$prueba.log" || { FALLO=1; grep -v "✓" "$TMP/$prueba.log" | tail -30; }
done
if [ $FALLO -ne 0 ]; then
  echo; echo "== Últimas líneas del servidor"; tail -40 "$TMP/servidor.log"
  exit 1
fi
echo; echo "Todas las pruebas pasaron."
