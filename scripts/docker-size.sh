#!/usr/bin/env bash
# Check the image size budget (PRD §5: < 50 MB). Usage: docker-size.sh IMAGE [MAX_MB]
#
# Measured size = sum of the gzip-compressed layers: what a registry stores and
# what each deploy pulls. `docker image inspect .Size` is NOT used because its
# meaning depends on the image store: unpacked layers with the classic store,
# compressed + unpacked with the containerd store. Working from `docker save`
# gives the same answer on both. The unpacked size is printed for information.
set -euo pipefail

image=${1:?usage: $0 IMAGE [MAX_MB]}
max_mb=${2:-50}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
docker save "$image" | tar -x -C "$tmp"

compressed=0 unpacked=0
layers=$(python3 -c 'import json,sys
for l in json.load(open(sys.argv[1]))[0]["Layers"]: print(l)' "$tmp/manifest.json")
[ -n "$layers" ] || { echo "no layers found in $image" >&2; exit 1; }

while read -r layer; do
	f=$tmp/$layer
	if gzip -t "$f" 2>/dev/null; then # containerd store: already compressed
		c=$(wc -c <"$f") u=$(gzip -dc "$f" | wc -c)
	else # classic store: plain tar
		c=$(gzip -6 -c "$f" | wc -c) u=$(wc -c <"$f")
	fi
	compressed=$((compressed + c)) unpacked=$((unpacked + u))
done <<<"$layers"

mb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1000000 }'; }
echo "image:             $image"
echo "compressed layers: $(mb $compressed) MB ($compressed bytes), limit < $max_mb MB"
echo "unpacked layers:   $(mb $unpacked) MB ($unpacked bytes), informational"

if [ "$compressed" -ge $((max_mb * 1000000)) ]; then
	echo "FAIL: image is not smaller than $max_mb MB" >&2
	exit 1
fi
