#!/bin/sh
# Container entrypoint (PRD §5).
#
#   1. As root: give /data to the unprivileged user, then drop to it.
#   2. Refuse to start unless the backup (LITESTREAM_*, R2 keys) is configured.
#   3. Restore the database from the replica if it is missing.
#   4. Refuse to upload a database made for another bucket over an existing backup.
#   5. Run the server under `litestream replicate`. This is an `exec`, so PID 1 is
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
	[ -z "${child:-}" ] || kill "$child" 2>/dev/null || true
	exit 143
}
trap stop TERM INT

# run COMMAND...: like COMMAND, but a signal interrupts it (see above).
run() {
	"$@" &
	child=$!
	status=0
	wait "$child" || status=$?
	child=
	return "$status"
}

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

# replica_has_files: is there anything below db/ in the bucket, usable or not?
replica_has_files() {
	list=$(mktemp)
	run litestream ltx -level all -config "$LITESTREAM_CONFIG_FILE" "$DB_PATH" >"$list" \
		|| die "cannot list the backup in bucket $LITESTREAM_BUCKET (see docs/runbook.md)"
	files=$(tail -n +2 "$list" | wc -l) # without the header
	rm -f "$list"
	[ "$files" -gt 0 ]
}

# The bucket that the database on the volume belongs to. Empty if unknown.
target_file=$db_dir/.backup-target
target="${LITESTREAM_ENDPOINT%/} $LITESTREAM_BUCKET"
recorded=$(cat "$target_file" 2>/dev/null) || recorded=

# -s: an empty file is not a database either, e.g. left by a full volume.
if [ ! -s "$DB_PATH" ]; then
	log "no database at $DB_PATH, restoring from the replica if there is one"
	# Exits 0 when the replica is empty (first deploy). Any other failure must stop
	# the container: starting with a new empty database would hide the real backup.
	# Litestream writes to $DB_PATH.tmp and renames it when it is complete and has
	# passed the check, so an interrupted restore starts over next time.
	run litestream restore -if-replica-exists -integrity-check quick -config "$LITESTREAM_CONFIG_FILE" "$DB_PATH" \
		|| die "restore failed; not starting with an empty database (see docs/runbook.md)"
	if [ -s "$DB_PATH" ]; then
		log "database restored from the replica"
	elif replica_has_files; then
		# Litestream calls a replica without a snapshot empty as well.
		die "bucket $LITESTREAM_BUCKET has backup files, but no snapshot to restore from;" \
			"not starting with an empty database (see docs/runbook.md)"
	else
		# Right for a new installation only. The same happens with the wrong bucket.
		log "WARNING: bucket $LITESTREAM_BUCKET has no backup, starting with a NEW EMPTY database"
	fi
elif [ -n "$recorded" ] && [ "$recorded" != "$target" ] && replica_has_files; then
	# Typically: started with the wrong bucket, which made an empty database, and
	# then corrected the variable. Litestream would upload that empty database as
	# the newest state of the real backup.
	die "the database on the volume belongs to another bucket ($recorded) and $target already has a backup;" \
		"not overwriting it (see docs/runbook.md)"
elif [ "$recorded" != "$target" ]; then
	log "WARNING: the existing database is now backed up to $target (before: ${recorded:-unknown})"
fi

if [ "$recorded" != "$target" ]; then
	# Litestream's own files say what the previous bucket has. With them it would
	# look for changes that it uploaded there and deleted here, and never make
	# progress. Without them it starts with a full copy. The database has it all.
	state=$db_dir/.$(basename "$DB_PATH")-litestream
	if [ -e "$state" ]; then
		mv "$state" "$db_dir/old-$(date -u +%Y%m%dT%H%M%SZ)-litestream" || die "cannot move $state"
	fi
	echo "$target" >"$target_file" || die "cannot write $target_file"
fi

log "database backup is on (bucket: $LITESTREAM_BUCKET)"
exec litestream replicate -config "$LITESTREAM_CONFIG_FILE" -exec "$SERVER"
