# shellcheck shell=bash disable=SC2034,SC2154 # variables shared with the caller
# Helpers for the container tests (docker-smoke.sh, docker-restore.sh). Source
# it with $image and $id set; $id is the prefix of every container, volume and
# network name.
# Everything that was started is removed on exit; after a failure the logs of all
# containers are printed first.
set -euo pipefail

# Any S3-compatible server works; pinned by digest (v1.12.0).
s3_image=versity/versitygw@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158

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

# start_s3 BUCKET: S3 server at http://s3:9000 in the network $id, sets $s3. With
# MINIO_BIN=/path/to/static/minio it is MinIO instead (there is no MinIO image on
# Docker Hub any more).
start_s3() {
	docker network create "$id" >/dev/null
	if [ -n "${MINIO_BIN:-}" ]; then
		start s3 --network "$id" --network-alias s3 -e MINIO_ROOT_USER=smoke-key -e MINIO_ROOT_PASSWORD=smoke-secret \
			-e MINIO_BROWSER=off -v "$MINIO_BIN:/minio:ro" --entrypoint /bin/sh "$image" \
			-c "mkdir -p /srv/s3/$1 && exec /minio server --address :9000 /srv/s3"
	else
		# versitygw's posix backend exposes each directory as a bucket.
		start s3 --network "$id" --network-alias s3 -e ROOT_ACCESS_KEY=smoke-key -e ROOT_SECRET_KEY=smoke-secret \
			--entrypoint /bin/sh "$s3_image" -c "mkdir -p /srv/s3/$1 && exec versitygw --port :9000 --region auto posix /srv/s3"
	fi
	s3=$c
}

# Every variable of PRD §5 with a dummy value.
env_full=(
	-e R2_ENDPOINT=http://s3:9000 -e R2_BUCKET=smoke-books
	-e R2_ACCESS_KEY_ID=smoke-key -e R2_SECRET_ACCESS_KEY=smoke-secret
	-e PORT=8080 -e DB_PATH=/data/library.db
	-e SESSION_SECRET=smoke-test-only-session-secret-0123456789abcdef0123456789abcdef
	-e ADMIN_EMAIL=admin@example.com -e ADMIN_PASSWORD=smoke-test-only-password
	-e LITESTREAM_BUCKET=smoke-db -e LITESTREAM_ENDPOINT=http://s3:9000
	-e MAX_UPLOAD_MB=500 -e APP_BASE_URL=https://book.agamtech.id
)

# wait_healthy CONTAINER: until /healthz answers 200; sets $port. It needs
# -p 127.0.0.1::8080.
wait_healthy() {
	for i in $(seq 100); do
		[ "$(docker inspect -f '{{.State.Running}}' "$1")" = true ] || fail "$1 exited"
		port=$(docker port "$1" 8080/tcp | sed -n '1s/.*://p') || port=
		health=$(curl -s -m 5 -w '\n%{http_code}' "http://127.0.0.1:$port/healthz") || health=
		[ "${health##*$'\n'}" != 200 ] || return 0
		[ "$i" -lt 100 ] || fail "$1: /healthz is not 200, last answer: ${health:-none}"
		sleep 0.2
	done
}
