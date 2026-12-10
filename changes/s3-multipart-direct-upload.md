### Changed

- Large media uploads to S3-compatible storage, including Cloudflare R2, now go straight to the bucket in 16 MiB parts from the web app, mobile app, CLI and SDK. Each part retries on its own, so a dropped connection no longer restarts a large video, and files above 5 GB no longer pass through the OpenPost server. Cancelling an upload releases the stored parts.
- Self-hosting: the bucket CORS rule no longer needs to expose the `ETag` header. Add a lifecycle rule that aborts incomplete multipart uploads (Cloudflare R2 does this after seven days by default). The upload-session API adds `accept_multipart`, a part-signing operation and an abort operation; see the media storage reference.
