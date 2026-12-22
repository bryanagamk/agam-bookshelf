#!/bin/sh
# Container entrypoint (PRD §5).
#
#   1. As root: give /data to the unprivileged user, then drop to it.
#   2. LITESTREAM_BUCKET + LITESTREAM_ENDPOINT set: restore the database if it is
#      missing, then run the server under `litestream replicate`.
#      Both unset: run the server WITHOUT backups and warn loudly.
#      Only one set: refuse to start (someone wanted backups and would not get them).
#
# Every path ends in `exec`, so PID 1 is litestream (which forwards SIGTERM to
# the server and waits for it) or the server itself.
set -eu

APP_USER=app
SERVER=/app/server
LITESTREAM_CONFIG_FILE=/etc/litestream.yml

log() { echo "entrypoint: $*" >&2; }
die() { log "ERROR: $*"; exit 1; }

if [ "$(id -u)" = 0 ]; then
	# Railway (and `docker run -v` with an existing volume) mounts /data owned by
	# root. Only touch what has the wrong owner; -h never follows symlinks.
	mkdir -p /data
	find /data ! -user "$APP_USER" -exec chown -h "$APP_USER:$APP_USER" {} + \
		|| die "cannot change the owner of /data to $APP_USER"
	# BusyBox su execs the shell in place (no extra process, environment is kept),
	# so this script stays PID 1. Saves installing su-exec.
	exec su -s /bin/sh "$APP_USER" -c "exec $0"
fi

: "${DB_PATH:=/data/library.db}"
export DB_PATH
db_dir=$(dirname "$DB_PATH")
mkdir -p "$db_dir" 2>/dev/null || true
if [ ! -d "$db_dir" ] || [ ! -w "$db_dir" ]; then
	die "$db_dir is not writable by uid $(id -u); start the container as root (default) or fix the volume owner"
fi

bucket=${LITESTREAM_BUCKET:-}
endpoint=${LITESTREAM_ENDPOINT:-}

if [ -z "$bucket" ] && [ -z "$endpoint" ]; then
	log "WARNING: ****************************************************************"
	log "WARNING: DATABASE BACKUP IS OFF: LITESTREAM_BUCKET and LITESTREAM_ENDPOINT"
	log "WARNING: are not set. If the /data volume is lost, ALL DATA IS LOST."
	log "WARNING: ****************************************************************"
	exec "$SERVER"
fi

[ -n "$bucket" ] || die "LITESTREAM_ENDPOINT is set but LITESTREAM_BUCKET is empty"
[ -n "$endpoint" ] || die "LITESTREAM_BUCKET is set but LITESTREAM_ENDPOINT is empty"
[ -n "${R2_ACCESS_KEY_ID:-}" ] && [ -n "${R2_SECRET_ACCESS_KEY:-}" ] \
	|| die "Litestream needs R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY"

if [ ! -e "$DB_PATH" ]; then
	log "no database at $DB_PATH, restoring from the replica if there is one"
	# Exits 0 when the replica is empty (first deploy). Any other failure must stop
	# the container: starting with a new empty database would hide the real backup.
	litestream restore -if-replica-exists -config "$LITESTREAM_CONFIG_FILE" "$DB_PATH" \
		|| die "restore failed; not starting with an empty database"
fi

log "database backup is ON (bucket: $bucket)"
exec litestream replicate -config "$LITESTREAM_CONFIG_FILE" -exec "$SERVER"
