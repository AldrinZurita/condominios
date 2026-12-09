#!/usr/bin/env bash
# Respaldo de la base de datos (pg_dump) + verificación de que se puede restaurar.
#
#   DATABASE_URL=postgres://...  bash scripts/respaldo.sh
#
# Variables opcionales:
#   RESPALDO_DIR   carpeta de destino (por defecto ./respaldos)
#   RESPALDO_DIAS  cuántos días conservar (por defecto 14)
#   VERIFICAR=0    omite la prueba de restauración (por defecto se hace)
#   SUBIR_A        comando que recibe la ruta del archivo para copiarlo FUERA del servidor
#                  (ej. 'rclone copy {} r2:respaldos' o 'aws s3 cp {} s3://mi-bucket/'; {} = ruta)
#
# Programarlo cada noche (cron):  15 3 * * *  cd /opt/condominios/backend && bash scripts/respaldo.sh >> respaldo.log 2>&1
# Un respaldo que vive en el mismo disco que la base NO es un respaldo: usa SUBIR_A o los respaldos
# automáticos del proveedor (Neon/Supabase/Railway guardan además el historial minuto a minuto, "point-in-time recovery").
set -euo pipefail

URL="${DATABASE_URL:-postgres://postgres@localhost:5433/condo}"
DIR="${RESPALDO_DIR:-./respaldos}"
DIAS="${RESPALDO_DIAS:-14}"
mkdir -p "$DIR"
ARCHIVO="$DIR/condo-$(date +%Y%m%d-%H%M%S).dump"

echo "[$(date -Is)] respaldando…"
pg_dump --format=custom --no-owner --dbname="$URL" --file="$ARCHIVO"
echo "  listo: $ARCHIVO ($(du -h "$ARCHIVO" | cut -f1))"

if [ "${VERIFICAR:-1}" != "0" ]; then
  # Restaura en una base temporal y cuenta filas: así se sabe que el respaldo sirve de verdad.
  BASE="${URL%/*}"
  TMP="condo_verif_$$"
  psql "$BASE/postgres" -qc "CREATE DATABASE $TMP" >/dev/null
  trap 'psql "$BASE/postgres" -qc "DROP DATABASE IF EXISTS $TMP" >/dev/null 2>&1 || true' EXIT
  pg_restore --no-owner --dbname="$BASE/$TMP" "$ARCHIVO" 2>/dev/null || true
  FILAS=$(psql "$BASE/$TMP" -Atc "SELECT (SELECT count(*) FROM condominios) || ' condominios, ' || (SELECT count(*) FROM mensajes) || ' mensajes'")
  echo "  verificado: restaurado en base temporal → $FILAS"
fi

if [ -n "${SUBIR_A:-}" ]; then
  echo "  subiendo fuera del servidor…"
  bash -c "${SUBIR_A//\{\}/$ARCHIVO}"
fi

# borra respaldos viejos
find "$DIR" -name 'condo-*.dump' -mtime +"$DIAS" -delete
echo "[$(date -Is)] terminado."
