# Container image

OpenPost publishes one multi-architecture container for **`linux/amd64`** and **`linux/arm64`**. Docker selects the native image for the host architecture.

## Build and security checks

The [Dockerfile](https://github.com/getopenpost/openpost/blob/main/deploy/docker/Dockerfile) owns the pinned Go and Alpine images, runtime packages, and container health check. CI supplies the frontend it already built and tested, so the image embeds the same files.

Before publishing an image, CI runs these checks on native AMD64 and ARM64 Linux runners:

- starts OpenPost with a fresh persistent database and checks health and readiness before and after a restart;
- exercises the bundled PostgreSQL, FFmpeg, and FFprobe inside the image;
- checks the OCI version and revision labels against the running server;
- generates an SPDX software bill of materials and a full vulnerability report for each architecture;
- blocks fixable high and critical vulnerabilities.

Scan reports remain in the GitHub Actions run for 14 days. They include lower-severity and unfixed findings. CI combines the two tested platform digests into the published image only after both pass. A passing scan does not mean an image has no vulnerabilities.

## Releases

A push to `main` builds both images with the predicted tag and full Git SHA. The release workflow requires green `main` CI for the tagged SHA. It verifies the multi-architecture index, both platform digests and each image's OCI labels before promoting the tested index without rebuilding. Production must report the same tag and SHA at `/api/v1/version` and pass `/api/v1/ready`.

GitHub releases include server binaries. They include new CLI binaries and a signed Android APK when those distributions change. Otherwise the notes link to the previous downloads. Internal build metadata and scan reports stay in Actions.

## Health and readiness

The container health check calls `/api/v1/health` to check that the HTTP process is alive. Traffic and deployment checks use the database-backed `/api/v1/ready`. See [Health Checks](health-checks.md).

## Updating the image

Dependabot checks the Docker directory weekly. Review Alpine's [release support dates](https://www.alpinelinux.org/releases/), update the Dockerfile, and run the image build, smoke test, and vulnerability scan. Scanner versions and severity settings live in `.github/workflows/ci.yml`.

Standalone server binaries need `ffmpeg` and `ffprobe` on the host for media operations. They are bundled in the container and supplied by Devenv for local development. OpenPost caps media probing and frame extraction at two concurrent processes, runs Bluesky GIF conversion on one dedicated slot, and caps each child at 1 GiB of virtual memory on Linux, so default deployment templates need no extra memory reservation.
