#!/bin/sh
# Container entrypoint (PRD §5).
#
#   1. As root: give /data to the unprivileged user, then drop to it.
#   2. Refuse to start unless the backup (LITESTREAM_*, R2 keys) is configured.
#   3. Restore the database from the replica if it is missing.
#   4. Run the server under `litestream replicate`. This is an `exec`, so PID 1 is
#      litestream, which forwards SIGTERM to the server and waits for it.
set -eu

APP_USER=app
SERVER=/app/server
LITESTREAM_CONFIG_FILE=/etc/litestream.yml

log() { echo "entrypoint: $*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# This shell is PID 1 until the last line, and the kernel drops SIGTERM for a
# PID 1 without a handler: `docker stop` would hang until SIGKILL. The shell
# only runs the handler between commands, or during `wait`.
stop() {
	log "stopped by a signal before the server was started"
	[ -z "${restore_pid:-}" ] || kill "$restore_pid" 2>/dev/null || true
	exit 143
}
trap stop TERM INT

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

# Without a backup, losing the volume loses all data, so there is no opt-out.
missing=
[ -n "${LITESTREAM_BUCKET:-}" ] || missing="$missing LITESTREAM_BUCKET"
[ -n "${LITESTREAM_ENDPOINT:-}" ] || missing="$missing LITESTREAM_ENDPOINT"
[ -n "${R2_ACCESS_KEY_ID:-}" ] || missing="$missing R2_ACCESS_KEY_ID"
[ -n "${R2_SECRET_ACCESS_KEY:-}" ] || missing="$missing R2_SECRET_ACCESS_KEY"
[ -z "$missing" ] || die "database backup is not configured, refusing to start; missing:$missing"

# -s: an empty file is not a database either, e.g. left by a full volume.
if [ ! -s "$DB_PATH" ]; then
	log "no database at $DB_PATH, restoring from the replica if there is one"
	# Exits 0 when the replica is empty (first deploy). Any other failure must stop
	# the container: starting with a new empty database would hide the real backup.
	# Litestream writes to $DB_PATH.tmp and renames it when it is complete and has
	# passed the check, so an interrupted restore starts over next time.
	litestream restore -if-replica-exists -integrity-check quick \
		-config "$LITESTREAM_CONFIG_FILE" "$DB_PATH" &
	restore_pid=$!
	wait "$restore_pid" || die "restore failed; not starting with an empty database (see docs/runbook.md)"
	restore_pid=
	if [ -s "$DB_PATH" ]; then
		log "database restored from the replica"
	else
		# Right for a new installation only. The same happens with the wrong bucket.
		log "WARNING: bucket $LITESTREAM_BUCKET has no backup, starting with a NEW EMPTY database"
	fi
fi

log "database backup is on (bucket: $LITESTREAM_BUCKET)"
exec litestream replicate -config "$LITESTREAM_CONFIG_FILE" -exec "$SERVER"
