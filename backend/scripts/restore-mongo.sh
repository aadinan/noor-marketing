#!/usr/bin/env bash
# Restores a gzipped MongoDB archive into a target database (requires explicit --confirm).
# Usage: MONGO_URI="mongodb://..." ./backend/scripts/restore-mongo.sh ./backups/mongo/noor-erp-YYYYMMDD.archive.gz --confirm
set -euo pipefail

ARCHIVE_PATH="${1:?Provide path to .archive.gz backup}"
CONFIRM="${2:-}"
MONGO_URI="${MONGO_URI:?MONGO_URI must be set}"

if [[ ! -f "${ARCHIVE_PATH}" ]]; then
  echo "[restore] ERROR: Archive not found: ${ARCHIVE_PATH}" >&2
  exit 1
fi

if [[ "${CONFIRM}" != "--confirm" ]]; then
  echo "[restore] Refusing destructive restore without --confirm flag." >&2
  echo "Usage: MONGO_URI=... $0 ${ARCHIVE_PATH} --confirm" >&2
  exit 1
fi

echo "[restore] Restoring ${ARCHIVE_PATH}..."
mongorestore --uri="${MONGO_URI}" --archive="${ARCHIVE_PATH}" --gzip --drop
echo "[restore] Restore completed successfully."
