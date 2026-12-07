#!/bin/sh
# Streaming STANDBY of the primary (read-only, hot standby). On first start it takes a base backup of the primary through the
# replication slot; afterwards it just follows. Promote it with:  docker compose exec db-replica pg_ctl promote -D "$PGDATA"
set -eu

: "${REPLICATION_PASSWORD:?set REPLICATION_PASSWORD}"
PRIMARY_HOST="${PRIMARY_HOST:-db-primary}"
export PGDATA="${PGDATA:-/var/lib/postgresql/data}"

if [ ! -s "$PGDATA/PG_VERSION" ]; then
  echo "standby: taking a base backup from $PRIMARY_HOST"
  mkdir -p "$PGDATA"
  chown -R postgres:postgres "$PGDATA"
  chmod 0700 "$PGDATA"
  until PGPASSWORD="$REPLICATION_PASSWORD" gosu postgres pg_basebackup -h "$PRIMARY_HOST" -U replicator -D "$PGDATA" -X stream -S replica1 -R -P; do
    echo "standby: primary not ready, retrying in 5s"
    rm -rf "${PGDATA:?}"/* 2>/dev/null || true
    sleep 5
  done
fi

exec gosu postgres postgres -c hot_standby=on -c max_connections="${REPLICA_MAX_CONNECTIONS:-200}" -c timezone=UTC
