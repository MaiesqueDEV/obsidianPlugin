#!/usr/bin/env sh
set -eu

# =============================================================================
# VaultBridge — Script de Backup Consistente (PostgreSQL + Blobs Criptografados)
# Uso:
#   DB_CONTAINER=vaultbridge-db BLOBS_VOLUME=vaultbridge_blobs ./backup.sh /backups/vaultbridge
# =============================================================================

BACKUP_ROOT="${1:-./backups}"
DB_CONTAINER="${DB_CONTAINER:-vaultbridge-db}"
DB_USER="${POSTGRES_USER:-vaultbridge}"
DB_NAME="${POSTGRES_DB:-vaultbridge}"
BLOBS_VOLUME="${BLOBS_VOLUME:-vaultbridge_blobs}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET_DIR="${BACKUP_ROOT}/${TIMESTAMP}"

mkdir -p "${TARGET_DIR}"

echo "[1/2] Gerando dump consistente do PostgreSQL..."
docker exec "${DB_CONTAINER}" pg_dump -U "${DB_USER}" -Fc "${DB_NAME}" > "${TARGET_DIR}/database.dump"

echo "[2/2] Arquivando volume de blobs criptografados (${BLOBS_VOLUME})..."
docker run --rm \
  -v "${BLOBS_VOLUME}:/source:ro" \
  -v "${TARGET_DIR}:/backup" \
  alpine:3.21 \
  tar -czf /backup/blobs.tar.gz -C /source .

echo "Backup concluído com sucesso em: ${TARGET_DIR}"
echo "NOTA: Os blobs permanecem criptografados (E2EE). Guarde suas Recovery Keys separadamente."
