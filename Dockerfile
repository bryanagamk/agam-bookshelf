# syntax=docker/dockerfile:1
#
# Agam Bookshelf: one small image with the Go server (SPA embedded) + Litestream.
#
# Every base image is pinned by tag AND digest; the digest is the checksum that
# is verified on pull, and the tag is only documentation. Update both together.
#
# Railway notes: `VOLUME` and `RUN --mount=type=cache` without a service-specific
# id are rejected by Railway's builder, so neither is used here.

# --- 1. SPA -> web/dist/app ---------------------------------------------------
FROM node:24-alpine3.22@sha256:191c9f0080fcbbc6547a85dc0ff7988072214a355aabdc1d2ec55a7dae5eea8a AS web
WORKDIR /src/web
# pnpm version comes from "packageManager" in web/package.json.
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

# --- 2. Static Go binary ------------------------------------------------------
# Must be >= the `go` line in go.mod. The Alpine version may differ from the other
# stages: only a static binary leaves this one.
FROM golang:1.26.12-alpine3.24@sha256:331a6c8bb44067c328e5bf9b1dece056b1583432ece8f14fd160166c12fc98ef AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/ web/
COPY --from=web /src/web/dist/app web/dist/app
# Reported by /healthz. `make docker-build` passes VERSION; Railway provides the
# commit SHA. .git is not in the build context, so Go cannot stamp it itself.
ARG VERSION=
ARG RAILWAY_GIT_COMMIT_SHA=
# Fail instead of silently embedding the placeholder page (see web/embed.go).
# Never add `-tags dev` here: it enables the X-Dev-User auth stub.
RUN test -f web/dist/app/index.html \
 && CGO_ENABLED=0 go build -trimpath \
      -ldflags="-s -w -X main.version=${VERSION:-$RAILWAY_GIT_COMMIT_SHA}" \
      -o /out/server ./cmd/server

# --- 3. Litestream (official release image) -----------------------------------
FROM litestream/litestream:0.5.21@sha256:6b1f965e3f8d6bc6b8b6664f956526b340e10b5f7ae04dc2b51c9cbce097d1a1 AS litestream

# --- 4. Runtime ---------------------------------------------------------------
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN addgroup -S -g 10001 app \
 && adduser -S -D -H -u 10001 -G app -h /data -s /sbin/nologin app \
 && install -d -o app -g app -m 0750 /data
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
COPY litestream.yml /etc/litestream.yml
COPY --chmod=0755 entrypoint.sh /app/entrypoint.sh
COPY --from=build /out/server /app/server

ENV PORT=8080 DB_PATH=/data/library.db
EXPOSE 8080

# No `USER app` on purpose: Railway mounts volumes owned by root, so the
# entrypoint starts as root only to fix ownership of /data and then drops to
# uid 10001 before running anything else. `docker run --user 10001` works too
# when the volume is already writable by that uid.
ENTRYPOINT ["/app/entrypoint.sh"]
