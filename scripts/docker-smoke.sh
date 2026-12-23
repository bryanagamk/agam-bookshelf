#!/usr/bin/env bash
# Smoke test for the production image. Usage: docker-smoke.sh IMAGE
#
# Runs the real server with every PRD §5 variable (dummy values) and a throwaway
# S3 server as Litestream target. Only case 2 replaces /app/server with a stub,
# to see from its log that SIGTERM arrives.
set -euo pipefail

image=${1:?usage: $0 IMAGE}
id=ab-008-smoke-$$
# shellcheck source-path=SCRIPTDIR source=docker-lib.sh
. "$(dirname "$0")/docker-lib.sh"

cat >"$tmp/server" <<'STUB'
#!/bin/sh
trap 'echo "stub: got SIGTERM"; exit 0' TERM
touch /data/library.db || exit 1
echo "stub: started uid=$(id -u) gid=$(id -g)"
while :; do sleep 1 & wait $!; done
STUB
chmod 755 "$tmp" "$tmp/server"

start_s3 smoke-db

# --- 1. real server, full env, new root-owned volume, backup on ---
new_volume real
start real --network "$id" -p 127.0.0.1::8080 --mount "$mount" "${env_full[@]}" "$image"
real=$c
wait_healthy "$real"
pass "real server: /healthz answers 200, database migrated on a new volume"
grep -q '/assets/index-' <<<"$(curl -fsS "http://127.0.0.1:$port/")" || fail "GET / is not the built SPA"
pass "real server: GET / serves the built SPA"
js=$(curl -fsS "http://127.0.0.1:$port/" | grep -o '/assets/index-[^"]*\.js' | head -n 1)
for enc in gzip br; do
	curl -fsS -o /dev/null -D - -H "Accept-Encoding: $enc" "http://127.0.0.1:$port$js" | tr -d '\r' >"$tmp/headers"
	grep -qix "content-encoding: $enc" "$tmp/headers" || fail "$js has no $enc copy in the image"
done
pass "real server: SPA files are sent as gzip and brotli"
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
