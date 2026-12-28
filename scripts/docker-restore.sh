#!/usr/bin/env bash
# Backup and restore test for the production image. Usage: docker-restore.sh IMAGE
#
# Writes data next to the running server, destroys the container and its volume,
# and checks that a new container gets everything back from the S3 server. Also
# the cases in which a restore must not end in an empty database.
# MINIO_BIN=/path/to/static/minio uses MinIO instead of the default S3 server.
set -euo pipefail

image=${1:?usage: $0 IMAGE}
id=ab-012-restore-$$
# shellcheck source-path=SCRIPTDIR source=docker-lib.sh
. "$(dirname "$0")/docker-lib.sh"

# The production image has no SQLite tool. Python's has FTS5 (3.13-alpine).
sqlite_image=python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e

cat >"$tmp/data.py" <<'PY'
"""data.py write N: add N books, highlights and notes, with their keys, and N rows
in each table of the achievements. data.py check: verify the database and print a fingerprint of everything in it."""
import hashlib, sqlite3, sys

# mode=rw: never create a database that the restore should have created.
c = sqlite3.connect("file:/data/library.db?mode=rw", uri=True, timeout=20, isolation_level=None)
c.execute("PRAGMA foreign_keys=ON")
one = lambda q, *a: c.execute(q, a).fetchone()[0]
FTS = {"books": "title, description, authors_text, tags_text, series", "highlights": "quote", "notes": "body"}

if sys.argv[1] == "write":
    c.execute("INSERT OR IGNORE INTO users (id, email, password_hash) VALUES (1, 'reader@example.com', 'x')")
    first = one("SELECT coalesce(max(id), 0) + 1 FROM books")
    for i in range(first, first + int(sys.argv[2])):
        c.execute("BEGIN IMMEDIATE")
        c.execute("INSERT INTO books (id, title, description, storage_key, file_size_bytes, file_sha256, page_count)"
                  " VALUES (?, ?, ?, 'k', 1, ?, 9)", (i, f"Laskar Pelangi {i}", "isi buku " * 40, f"sha-{i}"))
        c.execute("INSERT INTO highlights (id, user_id, book_id, page, quote, rects) VALUES (?, 1, ?, 1, ?, '[]')",
                  (i, i, f"kutipan {i}"))
        c.execute("INSERT INTO notes (id, user_id, book_id, highlight_id, page, body) VALUES (?, 1, ?, ?, 1, ?)",
                  (i, i, i, f"catatan {i}"))
        for kind in ("highlight", "note"):
            c.execute("INSERT INTO annotation_keys (user_id, key, kind, item_id) VALUES (1, ?, ?, ?)", (f"{kind}-{i}", kind, i))
        c.execute("INSERT INTO reading_days (user_id, day, book_id, pages, page_count) VALUES (1, '2026-12-26', ?, '1-3,9', 4)", (i,))
        c.execute("INSERT INTO book_reads (user_id, book_id, pages_before) VALUES (1, ?, 2)", (i,))
        c.execute("INSERT INTO badges (user_id, badge, day) VALUES (1, ?, '2026-12-26')", (f"badge-{i}",))
        for t, cols in FTS.items():
            c.execute(f"INSERT INTO {t}_fts (rowid, {cols}) SELECT id, {cols} FROM {t} WHERE id = ?", (i,))
        c.execute("COMMIT")
else:
    assert c.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity_check"
    assert not c.execute("PRAGMA foreign_key_check").fetchall(), "foreign_key_check"
    n = one("SELECT count(*) FROM books")
    for t, word in {"books": "pelangi", "highlights": "kutipan", "notes": "catatan"}.items():
        # rank 1 compares the index with the text in the table.
        c.execute(f"INSERT INTO {t}_fts ({t}_fts, rank) VALUES ('integrity-check', 1)")
        assert one(f"SELECT count(*) FROM {t}_fts WHERE {t}_fts MATCH ?", word) == n, f"search in {t}"
    assert one("SELECT count(*) FROM annotation_keys") == 2 * n, "annotation_keys"
    for t in ("reading_days", "book_reads", "badges"):
        assert one(f"SELECT count(*) FROM {t} WHERE user_id = 1") == n, t
    h = hashlib.sha256()
    for t, columns, without_rowid in c.execute("SELECT s.name, l.ncol, l.wr FROM sqlite_schema s, pragma_table_list(s.name) l"
                                               " WHERE s.type = 'table' AND l.schema = 'main' ORDER BY s.name").fetchall():
        # The index is checked above. Litestream writes to its own tables at each start.
        if "_fts" in t or t.startswith("_litestream_"):
            continue
        h.update(t.encode())
        order = ", ".join(map(str, range(1, columns + 1))) if without_rowid else "rowid"
        for row in c.execute(f'SELECT * FROM "{t}" ORDER BY {order}'):
            h.update(repr(row).encode())
    print(f"{n} books, {h.hexdigest()}")
PY
chmod 644 "$tmp/data.py"
# data ARGS...: run data.py on the volume in $mount.
data() {
	docker run --rm --network none --mount "$mount" -v "$tmp/data.py:/data.py:ro" "$sqlite_image" python3 /data.py "$@"
}
# app NAME [docker run args...]: the real server on the volume in $mount.
app() {
	name=$1; shift
	start "$name" --network "$id" -p 127.0.0.1::8080 --mount "$mount" "${env_full[@]}" "$@" "$image"
}
# destroy CONTAINER: remove it and the volume $v, like losing the machine.
destroy() {
	docker rm -f "$1" >/dev/null
	docker volume rm "$v" >/dev/null
}
# same_data WHAT: the database in $mount must equal $want.
same_data() {
	got=$(data check) || fail "$1: the restored database is damaged"
	[ "$got" = "$want" ] || fail "$1: data differs: want $want, got $got"
}
# wait_uploaded BUCKET: until something was uploaded. Litestream does not upload
# the rest at a stop within its first second (docs/runbook.md, §1).
wait_uploaded() {
	for _ in $(seq 50); do
		files=$(docker exec "$s3" find "/srv/s3/$1" -name '*.ltx')
		[ -z "$files" ] || return 0
		sleep 0.2
	done
	fail "nothing was uploaded to $1"
}
no_database() {
	files=$(docker run --rm --mount "$mount" --entrypoint /bin/ls "$image" -A /data)
	! grep -qx library.db <<<"$files" || fail "$1: left a database behind: $files"
}

start_s3 smoke-db

# --- 1. empty replica: a new installation starts ---
new_volume first
app first
wait_healthy "$c"
has_log "$c" "NEW EMPTY database" || fail "no warning about the empty replica"
pass "empty replica: a new installation starts, with a warning"

# --- 2. clean stop, container and volume gone ---
wait_uploaded smoke-db
data write 200
want=$(data check)
stop_cleanly "$c"
[ "$code" = 0 ] || fail "exit code $code after SIGTERM"
destroy "$c"
new_volume second
app second
wait_healthy "$c"
has_log "$c" "database restored from the replica" || fail "nothing was restored"
same_data "after a clean stop"
pass "clean stop, container and volume destroyed: everything is back ($want)"

# --- 3. the restored database is replicated too; no clean stop this time ---
data write 200
want=$(data check)
sleep 5 # docs/runbook.md: up to about 2 s of writes are lost
docker kill "$c" >/dev/null
destroy "$c"
new_volume third
app third
wait_healthy "$c"
same_data "after SIGKILL"
pass "SIGKILL 5 s after the last write, all destroyed: everything is back ($want)"
stop_cleanly "$c"

# --- 4. an empty database file does not hide the backup ---
new_volume zero
docker run --rm --mount "$mount" --entrypoint /bin/touch "$image" /data/library.db
app zero
wait_healthy "$c"
same_data "empty file"
pass "empty library.db on the volume: replaced by the backup"
stop_cleanly "$c"

# --- 5. empty volume and nothing answers at the endpoint ---
new_volume unreachable
app unreachable -e LITESTREAM_ENDPOINT=http://s3:1
exits_with_error "$c" "not starting with an empty database"
no_database "unreachable endpoint"
pass "endpoint unreachable: refuses to start, no database created"

# --- 6. SIGTERM during the first restore, then a normal start ---
new_volume sigterm
docker pause "$s3" >/dev/null
app sigterm
wait_log "$c" "restoring from the replica"
sleep 1
stop_cleanly "$c"
[ "$code" = 143 ] || fail "exit code $code after SIGTERM during the restore, expected 143"
no_database "SIGTERM during the restore"
docker unpause "$s3" >/dev/null
docker start "$c" >/dev/null
wait_healthy "$c"
same_data "start after an interrupted restore"
pass "SIGTERM during the restore: stops at once, the next start restores everything"

stop_cleanly "$c"

# --- 7. started with the wrong bucket, then only the variable is corrected ---
docker exec "$s3" mkdir /srv/s3/other-db /srv/s3/new-db
new_volume wrong
app wrong -e LITESTREAM_BUCKET=other-db
wait_healthy "$c"
wait_uploaded other-db
stop_cleanly "$c"
docker start "$c" >/dev/null
wait_healthy "$c" # the same bucket again is fine
stop_cleanly "$c"
app corrected
exits_with_error "$c" "belongs to another bucket"
# docs/runbook.md: set the empty database aside, then start.
docker run --rm --mount "$mount" --entrypoint /bin/sh "$image" \
	-c 'mkdir /data/old && mv /data/library.db* /data/.library.db-litestream /data/.backup-target /data/old/'
docker start "$c" >/dev/null
wait_healthy "$c"
same_data "after the wrong bucket"
pass "empty database of a wrong bucket: does not overwrite the backup, which is restored afterwards"
stop_cleanly "$c"

# --- 8. moving to a new, empty bucket needs no extra step ---
# write_and_forget: some writes, a clean stop, and then what Litestream does by
# itself 5 minutes later: delete the uploaded changes from the volume.
write_and_forget() {
	for _ in 1 2 3 4; do
		data write 5
		sleep 1.5
	done
	stop_cleanly "$c"
	docker run --rm --mount "$mount" --entrypoint /bin/sh "$image" -c \
		'cd /data/.library.db-litestream/ltx/0 && [ "$(ls | wc -l)" -gt 2 ] && rm $(ls | head -n -2)' \
		|| fail "there were no uploaded changes to delete"
}
# backed_up_to BUCKET WHAT: what the server on $mount writes now gets to BUCKET.
backed_up_to() {
	has_log "$c" "WARNING: the existing database is now backed up to http://s3:9000 $1" || fail "$2: no warning"
	sleep 5 # the first full copy alone does not show that later changes follow
	data write 20
	want=$(data check)
	sleep 5
	docker kill "$c" >/dev/null
	kept=$mount
	new_volume "$1-check"
	app "$1-check" -e LITESTREAM_BUCKET="$1"
	wait_healthy "$c"
	same_data "$2"
	docker rm -f "$c" >/dev/null
	mount=$kept
}
docker start "$c" >/dev/null
wait_healthy "$c"
write_and_forget
app moved -e LITESTREAM_BUCKET=new-db -e LITESTREAM_ENDPOINT=http://s3:9000/ # the same with and without /
wait_healthy "$c"
backed_up_to new-db "after moving to a new bucket"
pass "new empty bucket: the database is backed up there"

# --- 9. back to the old bucket: only when told that the volume is right ---
docker start "$id-moved" >/dev/null
c=$id-moved
wait_healthy "$c"
write_and_forget
app back
exits_with_error "$c" "belongs to another bucket"
docker run --rm --mount "$mount" --entrypoint /bin/rm "$image" /data/.backup-target # docs/runbook.md
docker start "$c" >/dev/null
wait_healthy "$c"
backed_up_to smoke-db "after returning to the old bucket"
pass "back to the old bucket: refused at first, then the volume is backed up there"

# --- 10. back to a bucket that has fewer changes than the one in between ---
# In case 9 the old bucket has more, and Litestream finds its way even with the
# files of the other bucket. Here it does not, and nothing says which bucket they
# belong to: they must be moved without a record as well.
docker exec "$s3" mkdir /srv/s3/few-db /srv/s3/many-db
new_volume few
app few -e LITESTREAM_BUCKET=few-db
wait_healthy "$c"
wait_uploaded few-db
data write 5
sleep 3
stop_cleanly "$c"
app many -e LITESTREAM_BUCKET=many-db
wait_healthy "$c"
wait_uploaded many-db
data write 20
write_and_forget
docker run --rm --mount "$mount" --entrypoint /bin/rm "$image" /data/.backup-target
docker start "$id-few" >/dev/null
c=$id-few
wait_healthy "$c"
backed_up_to few-db "after returning to a bucket with fewer changes"
pass "back to a bucket with fewer changes, without a record: the volume is backed up there"

# --- 11. the replica has files but no snapshot, e.g. after an R2 lifecycle rule ---
docker exec "$s3" rm -r /srv/s3/smoke-db/db/0009
new_volume nosnapshot
app nosnapshot
exits_with_error "$c" "no snapshot to restore from"
no_database "no snapshot"
pass "replica without a snapshot: refuses to start, no database created"

echo "PASS: $image"
