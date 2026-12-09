#!/usr/bin/env bash
# Automated MongoDB gzipped backup with retention cleanup.
# Usage: MONGO_URI="mongodb://..." BACKUP_DIR="/var/backups/noor-erp" RETENTION_DAYS=14 ./backend/scripts/backup-mongo.sh
set -euo pipefail

MONGO_URI="${MONGO_URI:?MONGO_URI must be set}"
BACKUP_DIR="${BACKUP_DIR:-./backups/mongo}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
ARCHIVE_PATH="${BACKUP_DIR}/noor-erp-${TIMESTAMP}.archive.gz"

mkdir -p "${BACKUP_DIR}"
echo "[backup] Starting mongodump to ${ARCHIVE_PATH}..."
mongodump --uri="${MONGO_URI}" --archive="${ARCHIVE_PATH}" --gzip

if [[ ! -s "${ARCHIVE_PATH}" ]]; then
  echo "[backup] ERROR: Backup archive is empty!" >&2
  exit 1
fi

echo "[backup] Pruning backups older than ${RETENTION_DAYS} days..."
find "${BACKUP_DIR}" -type f -name "noor-erp-*.archive.gz" -mtime "+${RETENTION_DAYS}" -delete

echo "[backup] Completed: ${ARCHIVE_PATH} ($(du -h "${ARCHIVE_PATH}" | cut -f1))"
