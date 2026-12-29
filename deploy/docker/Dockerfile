# The caller supplies the validated, canonical frontend directory as a named
# BuildKit context. CI builds this once, tests it, uploads it, and embeds the
# same bytes here instead of invoking Vite again.
FROM frontend_artifact AS frontend-builder

# Build stage for backend
FROM docker.io/library/golang:1.27.5-alpine@sha256:116c17d8c68fa18fe4d06e6701246279c4640780f2b45d91282fa33b3bc8e3b1 AS backend-builder

WORKDIR /app

# Store downloaded modules and compiled Go packages in real image layers so
# BuildKit's GHA cache persists them across ephemeral CI runners (BuildKit
# cache mounts are local to a single daemon and are never exported).
ENV GOCACHE=/go/build-cache

COPY apps/server/go.mod apps/server/go.sum ./apps/server/
RUN cd apps/server && go mod download

COPY apps/server/ ./apps/server/
# Warm-compile internal packages before embedding frontend assets so
# frontend-only changes hit the cached backend compilation layer.
RUN cd apps/server && CGO_ENABLED=0 GOOS=linux go build -buildvcs=false ./internal/...

# Package the frontend-owned build output at the backend embed boundary.
COPY --from=frontend-builder / ./apps/server/cmd/openpost/public

ARG VERSION=dev
ARG COMMIT=unknown

RUN cd apps/server && CGO_ENABLED=0 GOOS=linux go build -buildvcs=false -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" -o openpost ./cmd/openpost

# Runtime stage.
FROM docker.io/library/alpine:3.25.1@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS runtime

ARG VERSION=dev
ARG COMMIT=unknown
LABEL org.opencontainers.image.title="OpenPost" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.source="https://github.com/getopenpost/openpost" \
      org.opencontainers.image.base.name="docker.io/library/alpine:3.25.1" \
      org.opencontainers.image.base.digest="sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e"

# PostgreSQL 17 and its contrib extensions (citext, pg_trgm, unaccent) serve
# the bundled database when OPENPOST_DATABASE_URL is unset. su-exec lets the
# entrypoint drop root after fixing /data ownership. Create the user before
# removing BusyBox, which provides Alpine's adduser.
RUN apk add --no-cache ca-certificates ffmpeg tzdata su-exec \
    postgresql17 postgresql17-contrib \
    'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' \
    oils-for-unix-binsh coreutils findutils procps-ng wget grep sed gzip tar \
    && adduser -D -u 1000 openpost \
    && apk del --no-network busybox

WORKDIR /app

COPY --from=backend-builder /app/apps/server/openpost .
COPY --chmod=0755 deploy/docker/entrypoint.sh /usr/local/bin/openpost-entrypoint

RUN mkdir -p /data/media && chown -R openpost:openpost /data

ENV PATH=/usr/libexec/postgresql17:$PATH
ENV OPENPOST_PORT=8080
ENV OPENPOST_EDITION=selfhost
ENV OPENPOST_STORAGE_DRIVER=local
ENV OPENPOST_MEDIA_PATH=/data/media
ENV OPENPOST_DIAGNOSTICS_STATE_FILE=/data/diagnostics-installation-id

EXPOSE 8080

# Container health is process liveness. Traffic and rollout gates use /ready.
# The start period covers a first start that initializes PostgreSQL or
# imports a v7 SQLite database.
HEALTHCHECK --interval=30s --timeout=3s --start-period=2m --retries=3 \
    CMD wget --no-proxy --no-verbose --tries=1 --spider "http://localhost:${OPENPOST_PORT:-8080}/api/v1/health" || exit 1

STOPSIGNAL SIGTERM

# Started as root, the entrypoint fixes /data ownership and runs OpenPost as
# the openpost user; started as another user, it runs OpenPost directly.
ENTRYPOINT ["/usr/local/bin/openpost-entrypoint"]
CMD ["./openpost", "all"]
