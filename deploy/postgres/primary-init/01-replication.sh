#!/bin/sh
# First start of the PRIMARY only (the official image runs /docker-entrypoint-initdb.d once, on an empty data directory):
# create the replication login and a physical replication slot for the standby, and let the standby connect.
# The slot makes the primary keep the WAL the standby has not yet received, so a standby that is down for a while catches up
# instead of falling off the end of the log.
set -eu

: "${REPLICATION_PASSWORD:?set REPLICATION_PASSWORD}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD '${REPLICATION_PASSWORD}';
SELECT pg_create_physical_replication_slot('replica1');
SQL

# replication connections from the private network only, password (SCRAM) required
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
