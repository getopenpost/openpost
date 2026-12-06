# The caller supplies the validated, canonical frontend directory as a named
# BuildKit context. CI builds this once, tests it, uploads it, and embeds the
# same bytes here instead of invoking Vite again.
FROM frontend_artifact AS frontend-builder

# Build stage for backend
FROM docker.io/library/golang:1.27.4-alpine@sha256:0a5f7fe796599ff487605987432e7619ae45beeb2fba4c2ce0b907879932aebf AS backend-builder

WORKDIR /app

COPY apps/server/go.mod apps/server/go.sum ./apps/server/
RUN --mount=type=cache,target=/go/pkg/mod \
    cd apps/server && go mod download

COPY apps/server/ ./apps/server/
# Package the frontend-owned build output at the backend embed boundary.
COPY --from=frontend-builder / ./apps/server/cmd/openpost/public

ARG VERSION=dev
ARG COMMIT=unknown

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    cd apps/server && CGO_ENABLED=0 GOOS=linux go build -buildvcs=false -ldflags="-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" -o openpost ./cmd/openpost

# Runtime stage.
FROM docker.io/library/alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime

ARG VERSION=dev
ARG COMMIT=unknown
LABEL org.opencontainers.image.title="OpenPost" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.source="https://github.com/getopenpost/openpost" \
      org.opencontainers.image.base.name="docker.io/library/alpine:3.24.4" \
      org.opencontainers.image.base.digest="sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf"

# PostgreSQL 17 and its contrib extensions (citext, pg_trgm, unaccent) serve
# the bundled database when OPENPOST_DATABASE_URL is unset. su-exec lets the
# entrypoint drop root after fixing /data ownership.
RUN apk add --no-cache ca-certificates ffmpeg tzdata su-exec \
    postgresql17 postgresql17-contrib \
    'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' \
    'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

RUN adduser -D -u 1000 openpost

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
    CMD wget --no-verbose --tries=1 --spider http://localhost:8080/api/v1/health || exit 1

STOPSIGNAL SIGTERM

# Started as root, the entrypoint fixes /data ownership and runs OpenPost as
# the openpost user; started as another user, it runs OpenPost directly.
ENTRYPOINT ["/usr/local/bin/openpost-entrypoint"]
CMD ["./openpost", "all"]
