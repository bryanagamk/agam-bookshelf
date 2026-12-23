# Agam Bookshelf — developer tasks. Run `make help` for the list.

SHELL := /bin/bash

GOLANGCI_LINT_VERSION ?= v2.12.2
BIN        := bin/server
WEB        := web
PORT       ?= 8080
IMAGE      ?= agam-bookshelf:local
VERSION    ?= $(shell git describe --tags --always --dirty 2>/dev/null)
GO_LDFLAGS := -s -w -X main.version=$(VERSION)

.DEFAULT_GOAL := help

.PHONY: help
help: ## Show available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-13s\033[0m %s\n", $$1, $$2}'

# Install web dependencies only when the lockfile changed.
$(WEB)/node_modules/.modules.yaml: $(WEB)/package.json $(WEB)/pnpm-lock.yaml
	pnpm --dir $(WEB) install --frozen-lockfile
	@touch $@

.PHONY: deps
deps: $(WEB)/node_modules/.modules.yaml ## Install Go and web dependencies
	go mod download

.PHONY: dev
# Runs the Go binary and Vite directly (not via `go run`/`pnpm`) so we hold the
# real PIDs: if either process exits, or on Ctrl-C, both are stopped.
# Portable to macOS bash 3.2. No Go hot reload: re-run `make dev` after Go changes.
dev: $(WEB)/node_modules/.modules.yaml ## Run Go server (PORT, default 8080) + Vite on :5173 (proxies /api, /opds)
	@mkdir -p bin && go build -tags dev -o bin/server-dev ./cmd/server
	@echo "Go API on http://localhost:$(PORT) — open the app at http://localhost:5173"
	@cleanup() { trap - INT TERM EXIT; kill $$GO_PID $$VITE_PID 2>/dev/null; wait 2>/dev/null; }; \
	trap cleanup INT TERM EXIT; \
	PORT=$(PORT) ./bin/server-dev & GO_PID=$$!; \
	(cd $(WEB) && VITE_API_TARGET=http://localhost:$(PORT) exec ./node_modules/.bin/vite) & VITE_PID=$$!; \
	while kill -0 $$GO_PID 2>/dev/null && kill -0 $$VITE_PID 2>/dev/null; do sleep 1; done; \
	echo "make dev: a process exited, stopping the other"

.PHONY: web-build
web-build: $(WEB)/node_modules/.modules.yaml ## Build the SPA into web/dist/app
	pnpm --dir $(WEB) build

.PHONY: build
build: web-build ## Build the SPA and a single static binary with it embedded (bin/server)
	CGO_ENABLED=0 go build -trimpath -ldflags="$(GO_LDFLAGS)" -o $(BIN) ./cmd/server
	@echo "built $(BIN)"

.PHONY: docker-build
docker-build: ## Build the production image (IMAGE, default agam-bookshelf:local)
	docker build --build-arg VERSION=$(VERSION) -t $(IMAGE) .

.PHONY: docker-check
docker-check: ## Check image size (< 50 MB compressed), smoke-test the container, test backup and restore
	scripts/docker-size.sh $(IMAGE)
	scripts/docker-smoke.sh $(IMAGE)
	scripts/docker-restore.sh $(IMAGE)

.PHONY: test
test: $(WEB)/node_modules/.modules.yaml ## Run Go (production and `dev` build tag) and web tests
	go test ./...
	go test -tags dev ./cmd/... ./internal/...
	pnpm --dir $(WEB) test

.PHONY: lint
lint: $(WEB)/node_modules/.modules.yaml api-check ## go vet + golangci-lint + eslint + tsc + API contract check
	go vet ./...
	go vet -tags dev ./...
	@if command -v golangci-lint >/dev/null 2>&1; then \
		golangci-lint run ./... && golangci-lint run --build-tags dev ./...; \
	elif GOTOOLCHAIN=local go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION) version >/dev/null 2>&1; then \
		GOTOOLCHAIN=local go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION) run ./... && \
		GOTOOLCHAIN=local go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION) run --build-tags dev ./...; \
	else \
		echo "warning: golangci-lint unavailable (offline?), skipping; CI still runs it"; \
	fi
	pnpm --dir $(WEB) lint
	pnpm --dir $(WEB) typecheck

.PHONY: gen
gen: $(WEB)/node_modules/.modules.yaml ## Bundle the OpenAPI spec, generate web/src/api/schema.ts + MSW mock data
	pnpm --dir $(WEB) gen:api

.PHONY: api-check
api-check: $(WEB)/node_modules/.modules.yaml ## redocly lint + verify generated API artifacts are up to date
	pnpm --dir $(WEB) check:api

.PHONY: testdata
testdata: ## Regenerate PDF fixtures in testdata/pdf
	go run ./scripts/gen-testdata -out testdata/pdf

.PHONY: clean
clean: ## Remove build outputs
	rm -rf bin $(WEB)/dist/app
