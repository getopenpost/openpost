# Docker Run

Use `docker run` when you are an operator doing a quick test. For persistent long-running installs, prefer [Docker Compose](docker-compose.md).

The published image supports `linux/amd64` and `linux/arm64`. Docker selects the native image for the host. See [Container Image Support and Assurance](../operations/container-image.md).

```bash
docker volume create openpost_data

docker run -d \
  --name openpost \
  --restart unless-stopped \
  -p 8080:8080 \
  --mount source=openpost_data,target=/data \
  --env-file .env \
  -e OPENPOST_MEDIA_PATH=/data/media \
  ghcr.io/getopenpost/openpost:latest
```

Use the same `.env` guidance as the Compose setup. Without `OPENPOST_DATABASE_URL`, the container runs its bundled PostgreSQL and stores it in `/data/postgres`.
