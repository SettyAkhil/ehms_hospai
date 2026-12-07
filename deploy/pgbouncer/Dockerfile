# PgBouncer in front of PostgreSQL (transaction pooling). Build from the repository root:
#   docker build -f deploy/pgbouncer/Dockerfile -t ehms-pgbouncer .
FROM debian:bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbouncer ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY deploy/pgbouncer/pgbouncer.ini /etc/pgbouncer/pgbouncer.ini
COPY deploy/pgbouncer/entrypoint.sh /entrypoint.sh
# the entrypoint writes the user list (from secrets, at start) next to the config; PgBouncer must not run as root
RUN chmod 0755 /entrypoint.sh && chown -R postgres:postgres /etc/pgbouncer

USER postgres
EXPOSE 6432
ENTRYPOINT ["/entrypoint.sh"]
