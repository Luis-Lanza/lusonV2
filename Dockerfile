# syntax=docker/dockerfile:1
FROM node:26.8.1-bookworm-slim AS web
WORKDIR /build/web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit
COPY apps/web/index.html apps/web/tsconfig.json apps/web/tsconfig.e2e.json apps/web/playwright.config.ts apps/web/vite.config.ts ./
COPY apps/web/src ./src
# The repository's build script typechecks the browser sources and the e2e helpers
# together; both inputs travel into this stage and only dist/ leaves it.
COPY apps/web/e2e ./e2e
RUN npm run build

FROM golang:1.27.0-bookworm AS api
ENV GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org GOPRIVATE="" GONOSUMDB="" GOTOOLCHAIN=local
WORKDIR /build/api
COPY apps/api/go.mod apps/api/go.sum ./
RUN go mod download
COPY apps/api/internal ./internal
COPY apps/api/cmd ./cmd
COPY apps/api/migrations ./migrations
COPY apps/api/fixtures/embed.go apps/api/fixtures/catalog.json apps/api/fixtures/staff.json ./fixtures/
RUN CGO_ENABLED=0 go build -mod=readonly -trimpath -o /out/server ./cmd/server \
 && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /out/bootstrap-accounts ./cmd/bootstrap-accounts \
 && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /out/migrate ./cmd/migrate \
 && CGO_ENABLED=0 go build -mod=readonly -trimpath -o /out/importer ./cmd/importer

# Pure Go binaries: no shell, package manager, Node, source or writable assets.
# The importer travels with the server: the first installation of a deployment runs the
# binary of the same commit and the same verified image, with no second build to keep in
# sync and nothing new to trust.
FROM scratch
COPY --from=api --chown=0:0 --chmod=0555 /out/ /usr/local/bin/
COPY --from=web --chown=0:0 --chmod=0555 /build/web/dist/ /srv/web/
USER 1000:1000
ENV LUSON_WEB_DIR=/srv/web
# The runtime image has no shell, curl or wget: the probe is this binary asking
# its own listener. Exit 0 is the healthy document, 1 any other answer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["/usr/local/bin/server", "healthcheck"]
EXPOSE 8443
ENTRYPOINT ["/usr/local/bin/server"]
