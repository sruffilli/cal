#!/usr/bin/env bash
# WAL-safe SQLite snapshot script for self-hosted Cal deployments.
# Uses SQLite VACUUM INTO via Node's built-in node:sqlite (zero external sqlite3 dependency required).
#
# Usage:
#   ./scripts/backup-sqlite.sh [DB_PATH] [BACKUP_DIR]
# Defaults:
#   DB_PATH=/data/cal.sqlite
#   BACKUP_DIR=/data/backups
# Optional env:
#   RETAIN_DAYS=14  (delete snapshots older than this; set 0 to disable pruning)
set -euo pipefail

DB_PATH="${1:-${DB_PATH:-/data/cal.sqlite}}"
BACKUP_DIR="${2:-${BACKUP_DIR:-/data/backups}}"
RETAIN_DAYS="${RETAIN_DAYS:-14}"

if [[ ! -f "${DB_PATH}" ]]; then
  echo "error: database file not found: ${DB_PATH}" >&2
  exit 1
fi

mkdir -p "${BACKUP_DIR}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/cal-${STAMP}.sqlite"
TMP_FILE="${OUT_FILE}.tmp"

node -e '
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
const [dbPath, tmpPath, outPath] = process.argv.slice(1);
if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000;");
const escaped = tmpPath.replace(/\x27/g, "\x27\x27");
db.exec(`VACUUM INTO \x27${escaped}\x27`);
db.close();
fs.renameSync(tmpPath, outPath);
console.log(JSON.stringify({ level: "info", msg: "backup_created", db: dbPath, snapshot: outPath }));
' "${DB_PATH}" "${TMP_FILE}" "${OUT_FILE}"

if [[ "${RETAIN_DAYS}" =~ ^[0-9]+$ ]] && (( RETAIN_DAYS > 0 )); then
  find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'cal-*.sqlite' -mtime "+${RETAIN_DAYS}" -delete
fi
