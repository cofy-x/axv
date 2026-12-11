PNPM ?= $(shell command -v pnpm 2>/dev/null || echo npx --yes pnpm@12.11.2)
GO ?= go
E2E_ARGS ?=

.PHONY: help deps install dev build build-dashboard build-go test test-go test-macos typecheck format format-check check-docs check-arch check lint lint-go lint-fix lint-fix-format test-e2e test-vm-ui smoke-production verify-codex-live security audit-js audit-go clean

help:
	@echo "make deps | install | dev | build | test | test-macos | typecheck | format | format-check | check-docs | check-arch | check | lint | lint-fix | lint-fix-format | test-e2e | test-vm-ui | smoke-production | verify-codex-live | security"
	@echo "make build-dashboard  Build the dashboard assets"
	@echo "make build-go         Build the development server"
	@echo "make test-go          Run the server and VM probe Go tests"
	@echo "make lint-go          Run go vet on the server module"
	@echo "make audit-js         Audit JavaScript dependencies"
	@echo "make audit-go         Build and scan Go dependencies for vulnerabilities"
	@echo "make clean            Remove build outputs, coverage and browser reports"

deps:
	$(PNPM) install --frozen-lockfile
	cd apps/server && GOWORK=off $(GO) mod download

install: deps
	$(MAKE) build
	node scripts/build/install.mjs

dev:
	$(PNPM) run dev

build:
	$(PNPM) run build:production

build-dashboard:
	$(PNPM) run build

build-go:
	GO="$(GO)" node scripts/build/build-go.mjs

test: test-go
	$(PNPM) run test

test-go:
	GO="$(GO)" node scripts/ci/test-go.mjs

test-macos:
	GO="$(GO)" node scripts/ci/test-go.mjs -race \
		./apps/server/internal/profile/... \
		./apps/server/internal/terminal/... \
		./apps/server/internal/codex/... \
		./apps/server/internal/compute/provider/lima

typecheck:
	$(PNPM) run typecheck

format:
	$(PNPM) run format

format-check:
	$(PNPM) run format:check

check-docs:
	node scripts/ci/check-docs.mjs

check-arch:
	node scripts/ci/check-architecture.mjs

check: format-check check-docs check-arch typecheck lint

lint: lint-go check-arch
	$(PNPM) run lint

lint-go:
	cd apps/server && $(GO) vet ./...
	cd apps/server && $(GO) vet -tags ts_omit_webclient ./...
	if [ -d apps/server/internal/webui/dist ]; then cd apps/server && $(GO) vet -tags production,ts_omit_webclient ./...; fi

lint-fix:
	$(PNPM) run lint:fix

lint-fix-format:
	$(PNPM) run lint:fix:format

test-e2e:
	$(PNPM) exec playwright install chromium firefox webkit
	$(PNPM) run test:e2e $(E2E_ARGS)

test-vm-ui:
	$(PNPM) exec playwright install chromium
	$(PNPM) run test:e2e --project=chromium --project=chromium-touch --grep @vm-ui $(E2E_ARGS)

smoke-production:
	$(PNPM) run smoke:production

verify-codex-live:
	$(PNPM) run verify:codex-live

security: audit-js audit-go

audit-js:
	node scripts/ci/audit-js.mjs $(PNPM)

audit-go: build
	GO="$(GO)" node scripts/ci/audit-go.mjs

clean:
	rm -rf dist apps/dashboard/dist apps/server/internal/webui/dist coverage test-results playwright-report
