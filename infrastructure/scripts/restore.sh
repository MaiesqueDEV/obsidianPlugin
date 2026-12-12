#!/usr/bin/env sh
set -eu

# =============================================================================
# VaultBridge — Script de Restauração (PostgreSQL + Blobs Criptografados)
# Uso:
#   DB_CONTAINER=vaultbridge-db BLOBS_VOLUME=vaultbridge_blobs ./restore.sh /backups/vaultbridge/20261212T100000Z
# =============================================================================

SOURCE_DIR="${1:-}"
if [ -z "${SOURCE_DIR}" ] || [ ! -f "${SOURCE_DIR}/database.dump" ] || [ ! -f "${SOURCE_DIR}/blobs.tar.gz" ]; then
  echo "Uso: $0 <diretorio-do-backup>"
  echo "O diretório deve conter database.dump e blobs.tar.gz."
  exit 1
fi

DB_CONTAINER="${DB_CONTAINER:-vaultbridge-db}"
DB_USER="${POSTGRES_USER:-vaultbridge}"
DB_NAME="${POSTGRES_DB:-vaultbridge}"
BLOBS_VOLUME="${BLOBS_VOLUME:-vaultbridge_blobs}"

echo "[1/2] Restaurando PostgreSQL..."
docker exec -i "${DB_CONTAINER}" pg_restore -U "${DB_USER}" -d "${DB_NAME}" --clean --if-exists < "${SOURCE_DIR}/database.dump"

echo "[2/2] Restaurando blobs criptografados no volume (${BLOBS_VOLUME})..."
docker run --rm \
  -v "${BLOBS_VOLUME}:/target" \
  -v "${SOURCE_DIR}:/backup:ro" \
  alpine:3.21 \
  sh -c "rm -rf /target/* && tar -xzf /backup/blobs.tar.gz -C /target"

echo "Restauração concluída com sucesso. Reinicie o container vaultbridge-server."
