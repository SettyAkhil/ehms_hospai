#!/bin/sh
# Builds PgBouncer's user list from secrets at container start, then runs PgBouncer.
# Passwords come from the environment (Compose secrets / .env), so nothing sensitive is ever written to the repository.
#
#   APP_DB_USER / APP_DB_PASSWORD   the runtime role (ehms_app_user): the only account the web app uses through the pooler
#   PGBOUNCER_ADMIN_PASSWORD        optional: password for the pgbouncer_admin console user (stats/pause/reload)
set -eu

: "${APP_DB_USER:?set APP_DB_USER}"
: "${APP_DB_PASSWORD:?set APP_DB_PASSWORD}"

USERLIST=/etc/pgbouncer/userlist.txt
umask 077
: > "$USERLIST"
# plain-text entries let PgBouncer verify clients with SCRAM and log in to PostgreSQL itself
printf '"%s" "%s"\n' "$APP_DB_USER" "$APP_DB_PASSWORD" >> "$USERLIST"
if [ -n "${PGBOUNCER_ADMIN_PASSWORD:-}" ]; then
  printf '"pgbouncer_admin" "%s"\n' "$PGBOUNCER_ADMIN_PASSWORD" >> "$USERLIST"
fi

exec pgbouncer /etc/pgbouncer/pgbouncer.ini
