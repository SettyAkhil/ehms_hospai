#!/bin/sh
# Base backups for point-in-time recovery. Together with the continuously archived WAL (the primary's archive_command writes every
# finished WAL segment to /wal_archive), any moment since the oldest base backup can be restored.
#
# Runs forever: a base backup now, then one every BACKUP_INTERVAL_HOURS (default 24). Backups older than BACKUP_KEEP_DAYS (default 14)
# are removed, and so is archived WAL older than the oldest backup kept (it can never be needed again).
set -eu

: "${REPLICATION_PASSWORD:?set REPLICATION_PASSWORD}"
PRIMARY_HOST="${PRIMARY_HOST:-db-primary}"
INTERVAL=$(( ${BACKUP_INTERVAL_HOURS:-24} * 3600 ))
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

while true; do
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  target="/backups/base_$stamp"
  mkdir -p "$target"
  if PGPASSWORD="$REPLICATION_PASSWORD" pg_basebackup -h "$PRIMARY_HOST" -U replicator -D "$target" -Ft -z -X fetch -c fast; then
    echo "backup $stamp complete ($(du -sh "$target" | cut -f1))"
  else
    echo "backup $stamp FAILED" >&2
    rm -rf "$target"
  fi
  find /backups -maxdepth 1 -name 'base_*' -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} + 2>/dev/null || true
  oldest="$(ls -1d /backups/base_* 2>/dev/null | head -n 1 || true)"
  if [ -n "$oldest" ]; then
    find /wal_archive -type f ! -newer "$oldest" -exec rm -f {} + 2>/dev/null || true
  fi
  sleep "$INTERVAL"
done
