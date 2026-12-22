#!/usr/bin/env bash
# Smoke test for the production image. Usage: docker-smoke.sh IMAGE
#
# Runs the real server with every PRD §5 variable (dummy values) and a throwaway
# S3 server as Litestream target. Only case 2 replaces /app/server with a stub,
# to see from its log that SIGTERM arrives.
set -euo pipefail

image=${1:?usage: $0 IMAGE}
# Any S3-compatible server works; pinned by digest (v1.12.0).
s3_image=versity/versitygw@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158

id=ab-008-smoke-$$
tmp=$(mktemp -d)
containers=() volumes=()
cleanup() {
	status=$?
	if [ "$status" -ne 0 ]; then
		for c in "${containers[@]}"; do
			echo "--- logs: $c" >&2
			docker logs "$c" >&2 2>&1 || true
		done
	fi
	[ ${#containers[@]} -eq 0 ] || docker rm -f "${containers[@]}" >/dev/null 2>&1 || true
	[ ${#volumes[@]} -eq 0 ] || docker volume rm "${volumes[@]}" >/dev/null 2>&1 || true
	docker network rm "$id" >/dev/null 2>&1 || true
	rm -rf "$tmp"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "ok   $*"; }

# start NAME [docker run args...]: run detached; sets $c
start() {
	c=$id-$1; shift
	containers+=("$c")
	docker run -d --name "$c" "$@" >/dev/null
}
# new_volume NAME: empty volume owned by root, like a fresh Railway volume; sets
# $mount. volume-nocopy matters: without it Docker copies the owner of the
# image's /data onto an empty volume and hides permission problems.
new_volume() {
	v=$id-$1; volumes+=("$v")
	docker volume create "$v" >/dev/null
	mount="type=volume,src=$v,dst=/data,volume-nocopy"
}
logs() { docker logs "$1" 2>&1; }
has_log() { grep -qF -- "$2" <<<"$(logs "$1")"; }
wait_log() {
	for _ in $(seq 75); do
		has_log "$1" "$2" && return
		sleep 0.2
	done
	fail "$1: no log line containing: $2"
}
# stop_cleanly CONTAINER: SIGTERM must end it well before the SIGKILL at 20 s.
stop_cleanly() {
	docker stop -t 20 "$1" >/dev/null
	code=$(docker inspect -f '{{.State.ExitCode}}' "$1")
	[ "$code" != 137 ] || fail "$1 ignored SIGTERM and was killed"
}
# exits_with_error CONTAINER MESSAGE: it must stop by itself, before the server runs.
exits_with_error() {
	code=$(timeout 60 docker wait "$1") || fail "$1 did not exit"
	[ "$code" != 0 ] || fail "$1 exited 0, expected an error"
	has_log "$1" "$2" || fail "$1: missing error message: $2"
	! has_log "$1" "listening" || fail "$1 started the server anyway"
}

# is_unavailable_health BODY: a Health object as sent with a 503.
is_unavailable_health() {
	python3 -c 'import datetime, json, sys
h = json.loads(sys.argv[1])
assert set(h) == {"status", "db", "version", "time"}
assert h["status"] == "unavailable" and h["db"] == "error" and isinstance(h["version"], str)
datetime.datetime.strptime(h["time"], "%Y-%m-%dT%H:%M:%SZ")' "$1" 2>/dev/null
}

cat >"$tmp/server" <<'STUB'
#!/bin/sh
trap 'echo "stub: got SIGTERM"; exit 0' TERM
touch /data/library.db || exit 1
echo "stub: started uid=$(id -u) gid=$(id -g)"
while :; do sleep 1 & wait $!; done
STUB
chmod 755 "$tmp" "$tmp/server"

docker network create "$id" >/dev/null
# versitygw's posix backend exposes each directory as a bucket.
start s3 --network "$id" --network-alias s3 -e ROOT_ACCESS_KEY=smoke-key -e ROOT_SECRET_KEY=smoke-secret \
	--entrypoint /bin/sh "$s3_image" -c 'mkdir -p /srv/s3/smoke-db && exec versitygw --port :9000 --region auto posix /srv/s3'

env_full=(
	-e R2_ENDPOINT=http://s3:9000 -e R2_BUCKET=smoke-books
	-e R2_ACCESS_KEY_ID=smoke-key -e R2_SECRET_ACCESS_KEY=smoke-secret
	-e PORT=8080 -e DB_PATH=/data/library.db
	-e SESSION_SECRET=smoke-test-only-session-secret-0123456789abcdef0123456789abcdef
	-e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD=smoke-test-only-password
	-e LITESTREAM_BUCKET=smoke-db -e LITESTREAM_ENDPOINT=http://s3:9000
	-e MAX_UPLOAD_MB=500 -e APP_BASE_URL=https://book.agamtech.id
)

# --- 1. real server, full env, new root-owned volume, backup on ---
new_volume real
start real --network "$id" -p 127.0.0.1::8080 --mount "$mount" "${env_full[@]}" "$image"
real=$c
for i in $(seq 100); do
	[ "$(docker inspect -f '{{.State.Running}}' "$real")" = true ] || fail "server container exited"
	port=$(docker port "$real" 8080/tcp | sed -n '1s/.*://p') || port=
	health=$(curl -s -m 5 -w '\n%{http_code}' "http://127.0.0.1:$port/healthz") || health=
	case ${health##*$'\n'} in
	200) break ;;
	503)
		# TODO(AB-003): delete this 503 case, so that only 200 passes, once the
		# database is wired into cmd/server. Until then the server is up but has
		# no database. Only a valid Health body (api/paths/system.yaml) counts.
		if is_unavailable_health "${health%$'\n'*}"; then
			echo "WARN /healthz is 503 (no database yet): accepted only until AB-003"
			break
		fi
		;;
	esac
	[ "$i" -lt 100 ] || fail "/healthz not ready, last answer: ${health:-none}"
	sleep 0.2
done
pass "real server: /healthz answers ${health##*$'\n'}"
grep -q '/assets/index-' <<<"$(curl -fsS "http://127.0.0.1:$port/")" || fail "GET / is not the built SPA"
pass "real server: GET / serves the built SPA"
has_log "$real" "database backup is on" || fail "backup should be on"
uids=$(docker exec "$real" sh -c 'for p in 1 $(pidof server); do awk "/^Uid/{print \$2}" /proc/$p/status; done' | sort -u)
[ "$uids" = 10001 ] || fail "litestream/server run as uid: $uids"
pass "real server: litestream (PID 1) and server run as uid 10001"
stop_cleanly "$real"
[ "$code" = 0 ] || fail "exit code $code after SIGTERM"
pass "real server: SIGTERM stops litestream and server, exit 0"

# --- 2. existing volume with root-owned files in it; backup on ---
new_volume rootowned
docker run --rm --mount "$mount" --entrypoint /bin/sh "$image" \
	-c 'touch /data/library.db && mkdir /data/sub && touch /data/sub/f'
start rootowned --network "$id" --mount "$mount" -v "$tmp/server:/app/server:ro" "${env_full[@]}" "$image"
wait_log "$c" "stub: started uid=10001 gid=10001"
owners=$(docker exec "$c" sh -c 'stat -c %u:%g /data /data/library.db /data/sub/f' | sort -u)
[ "$owners" = 10001:10001 ] || fail "wrong owners in /data: $owners"
stop_cleanly "$c"
has_log "$c" "stub: got SIGTERM" || fail "SIGTERM did not reach the server through litestream"
pass "root-owned files: ownership fixed, SIGTERM reaches the server through litestream"

# --- 3. backup not configured: fail fast ---
start nobackup "${env_full[@]}" -e LITESTREAM_BUCKET= -e LITESTREAM_ENDPOINT= "$image"
exits_with_error "$c" "missing: LITESTREAM_BUCKET LITESTREAM_ENDPOINT"
start partial "${env_full[@]}" -e LITESTREAM_ENDPOINT= "$image"
exits_with_error "$c" "missing: LITESTREAM_ENDPOINT"
pass "LITESTREAM_* missing (both or one): refuses to start"

# --- 4. started with --user on a root-owned volume: clear error, not a crash later ---
new_volume user
start user --user 10001:10001 --mount "$mount" "${env_full[@]}" "$image"
exits_with_error "$c" "/data is not writable by uid 10001"
pass "--user with unwritable volume: clear error"

# --- 5. empty volume and the replica cannot be read: never start with an empty DB ---
start badreplica --network "$id" "${env_full[@]}" -e LITESTREAM_BUCKET=no-such-bucket "$image"
exits_with_error "$c" "not starting with an empty database"
pass "restore error: refuses to start with an empty database"

echo "PASS: $image"
