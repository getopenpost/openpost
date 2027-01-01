# Media Storage

This page is for operators choosing local or S3-compatible media storage.

OpenPost stores media on the local file system by default. It can also use S3 or R2 storage.

## Video processing dependency

OpenPost requires `ffmpeg` and `ffprobe` from the same FFmpeg installation on `PATH` to verify uploaded videos and create posters. The official Docker image includes both tools. Project development and standalone release checks use the `pkgs.ffmpeg` input pinned by `devenv.lock`. Standalone binaries do not bundle FFmpeg, so install a maintained FFmpeg package for the host before starting OpenPost and keep both commands together when upgrading it. A video stays unavailable for publishing if the server cannot complete this verification; Media shows the processing error and offers a retry after the dependency or file problem is fixed.

## Key settings

- `OPENPOST_MEDIA_PATH` controls where files are stored on disk.
- `OPENPOST_MEDIA_URL` controls how those files are exposed publicly. Its default
  `/media` path is resolved against `OPENPOST_PUBLIC_URL`, which falls back to
  `OPENPOST_APP_URL`.
- `OPENPOST_STORAGE_DRIVER` chooses `local` or `s3`.

## Recommended production values

```sh
OPENPOST_MEDIA_PATH=/data/media
OPENPOST_APP_URL=https://openpost.example.com
OPENPOST_PUBLIC_URL=https://openpost.example.com
```

The default `OPENPOST_MEDIA_URL=/media` becomes
`https://openpost.example.com/media`. Set an absolute `OPENPOST_MEDIA_URL` when
media uses a separate domain or path.

## Why public media URLs matter

Threads, Facebook, Instagram, and some TikTok posts need a public HTTPS link to the media. Those posts will fail if the social network cannot open the file.

## Backups

Back up the media directory together with the database when using local storage. For S3/R2-style storage, back up the bucket or configure provider-side versioning and lifecycle protection.

## Lifecycle cleanup

OpenPost applies a fixed application-level lifecycle to local and S3-compatible storage:

- Post-specific temporary media moves to Trash after its final successful publication or 14 days without use.
- Trash remains recoverable for seven days, then becomes eligible for permanent removal.
- Favorites, tags, collections, brand files, active posts and publications, retryable work, source relationships, and live editor projects protect their media from automatic cleanup.

These periods are not workspace or environment settings. The deprecated `media_cleanup_days` API field remains only for old clients: reads return `14` and writes are ignored. Old queued cleanup jobs that contain a `days` value also use the fixed 14-day policy.

Each cleanup run computes protection once for a bounded database batch. OpenPost commits database changes before it asks local or remote object storage to delete bytes, so a slow storage service does not keep a PostgreSQL transaction open.

## S3-compatible storage

Use these settings for S3/R2-style storage:

```sh
OPENPOST_STORAGE_DRIVER=s3
OPENPOST_S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
OPENPOST_S3_REGION=auto
OPENPOST_S3_BUCKET=openpost-media
OPENPOST_S3_ACCESS_KEY_ID=...
OPENPOST_S3_SECRET_ACCESS_KEY=...
OPENPOST_S3_PUBLIC_BASE_URL=https://media.openpost.example
OPENPOST_S3_FORCE_PATH_STYLE=false
```

## Cloud mode

When `OPENPOST_EDITION=cloud`, OpenPost refuses to start unless:

- `OPENPOST_STORAGE_DRIVER=s3`
- `OPENPOST_S3_REGION` is set
- `OPENPOST_S3_BUCKET` is set
- `OPENPOST_S3_ACCESS_KEY_ID` is set
- `OPENPOST_S3_SECRET_ACCESS_KEY` is set
- `OPENPOST_S3_PUBLIC_BASE_URL` is set

`OPENPOST_S3_PUBLIC_BASE_URL` is required in cloud mode because social networks need stable public media links.

At startup, OpenPost writes, reads, verifies, copies, and deletes a small object under
`.openpost-readiness/`. The bucket credential must allow `PutObject`,
`GetObject`, and `DeleteObject`, not only bucket discovery. Sealing an upload
uses `CopyObject`, which the same read and write permissions cover on most stores;
the check names it when the store refuses the copy. The readiness
endpoint repeats this bounded capability check after a short cache interval and
returns `503` if required object storage is unavailable. Normal S3 reads,
writes, multipart uploads, and deletes inherit caller cancellation and
deadlines without imposing a shorter limit on large media streams.

The browser can upload straight to S3 or R2. OpenPost sends larger files in parts without loading the whole file into memory.

For direct browser uploads, the bucket must allow CORS requests from the OpenPost app origin. For Cloudflare R2, apply a bucket CORS rule like this, replacing the origin with your `OPENPOST_APP_URL`:

```json
{
  "rules": [
    {
      "allowed": {
        "origins": ["https://app.openpost.example"],
        "methods": ["PUT"],
        "headers": ["Content-Type"]
      },
      "maxAgeSeconds": 3600
    }
  ]
}
```

Save the rule as `cors.json`, apply it with `wrangler r2 bucket cors set <bucket> --file cors.json`, and verify it with `wrangler r2 bucket cors list <bucket>`. Without this rule, the browser blocks the upload and reports `Failed to fetch`.

The browser does not need to read the `ETag` response header: OpenPost lists the uploaded parts from the bucket when it completes a multipart upload.

Add a lifecycle rule that aborts incomplete multipart uploads after one day or more. OpenPost aborts cancelled, failed and expired uploads itself; the rule also covers an upload that was started when the server stopped. R2 aborts incomplete multipart uploads after seven days by default. For AWS S3, add an `AbortIncompleteMultipartUpload` lifecycle rule.

Streaming upload flow:

1. Call `POST /api/v1/media/upload-session` with `workspace_id`, `filename`, `mime_type`, and `size`. Add `accept_multipart: true` when the client can upload parts.
2. When `upload.mode` is `single`, upload the file to the returned `PUT` target with the returned headers. For a relative OpenPost target, use the same OpenPost bearer credential or browser session. For an absolute presigned bucket target, send only the returned upload headers; never send the OpenPost bearer token or session cookie to the storage host.
3. When `upload.mode` is `multipart`, split the file into `upload.multipart.part_count` parts of `part_size` bytes, the last holding the remainder. Sign up to `max_parts_per_request` part numbers at a time with `POST upload.multipart.parts_url`, then `PUT` each part's bytes to its presigned URL with its headers. Retry a failed part on its own; sign it again when its URL has expired. To cancel, call `POST upload.multipart.abort_url`.
4. Call `POST /api/v1/media/upload-session/{media_id}/complete` with the same `workspace_id`. Add `accept_pending: true` when the client can wait: for a file larger than 512 MiB the server then answers `202` with `Retry-After`, and the client repeats the call until it returns `200`.

A presigned `PUT` URL stays valid until it expires, so OpenPost never uses the object it writes as finished media. Completion first copies that object inside the bucket to a new `sealed-` key that no client gets a URL for, then checks the copy, and records the copy's key with the finished media row. The uploaded object is deleted, and deleted again after its URL has expired. The parts of a multipart upload go to a `sealed-` key directly, because their URLs stop working when OpenPost completes the upload. An unfinished upload has no readable file at `/media/`.

When OpenPost later sends a sealed file to a social network from its first byte, it compares the bytes with the SHA-256 from completion and stops the upload if they differ. An upload that continues from a later byte, and a network that downloads the file from a link, do not get this second check. Keep the object keys when you move a bucket; the check does not depend on `ETag` values, so the copy tool does not matter.

Completion reads the whole stored object to check its size and compute its SHA-256 for deduplication. Cold object storage can serve it at about 30 MB/s, so a large video takes minutes, longer than a proxy such as Cloudflare waits for a response (100 seconds). When the client accepts a pending answer, a `media_upload_verify` job on its own worker lane seals and reads the object instead and records the result on the media row; the next completion call finishes the upload from that result. Clients that do not send the flag keep the synchronous behavior.

S3-compatible storage returns a presigned browser-to-bucket target for files within the provider's single-request limit of 5 GB. A client that accepts multipart uploads sends files larger than 64 MiB to the bucket in parts instead, so a dropped connection costs one part rather than the whole file. Parts are 16 MiB, or larger when a file needs more than 10,000 parts; every part except the last has the same size, as Cloudflare R2 requires. OpenPost completes the upload from the parts the bucket lists and checks every part's size, so the browser does not report part checksums. Older clients that do not accept multipart uploads send files above 5 GB through an authenticated OpenPost target, which writes them to the bucket as 8 MiB parts; a proxy such as Cloudflare that limits request bodies blocks that path. Local storage uses the same authenticated streaming target and writes directly to disk. Configure the reverse proxy in front of OpenPost to accept the largest video size you intend to support; X subscribed accounts can upload videos as large as 16 GiB.

## Serving media from S3-compatible storage

OpenPost checks the viewer's session, token or signed link on every `GET /media/{id}` request. With S3-compatible storage, it then sends a browser that is playing audio or video, or opening a file in a new tab, to a presigned bucket URL with a `302` redirect, so large files do not stream through OpenPost or a proxy in front of it. The redirect is marked `private, no-store`. The bucket URL lasts 30 minutes from the start of a 5-minute signing window, so it stays valid for at least 25 minutes and repeated views within a window reuse the browser cache. It asks the bucket to answer with the stored media type (`response-content-type`) and a private cache lifetime (`response-cache-control`).

OpenPost keeps streaming in every other case:

- Requests that send an `Authorization` header, such as the mobile app, the CLI and SDKs. S3 rejects a presigned request that also carries a bearer header, and some HTTP clients forward it on redirects.
- Script fetches, fonts and media elements loaded with `crossorigin`, including the Video Editor and Image Editor imports and the cover frame picker. Following them to the bucket would need bucket CORS rules for reads and would taint canvases that read the frames.
- Images, thumbnails and video posters. They are small, keep their private one-day browser cache, and are often drawn into canvases.
- Files that OpenPost serves as downloads (active documents and unknown types), so the forced download and sandbox headers stay in place.
- `HEAD` requests, signed links fetched by social networks and public link checks. Social networks fetch with server-side clients that do not send browser fetch metadata, and TikTok only pulls from verified URL prefixes.
- Local storage.

The bucket response cannot carry OpenPost's `X-Content-Type-Options: nosniff` or sandbox policy. It is served from the bucket's own origin, so it cannot reach the OpenPost app origin, and only formats OpenPost already allows inline are redirected. No bucket CORS rule is needed for redirected playback.

OpenPost makes a pending Media item first. After upload, it checks the saved file, finds matching files with SHA-256, makes a thumbnail when possible, records usage, and marks the file ready. It does not keep a large file in app memory.

The web app uses upload sessions automatically for current local and S3-compatible deployments. It falls back to the legacy multipart endpoint only when the server does not advertise upload-session support.

OpenPost can reuse a file it already sent to a social network when one account
needs a retry. Networks that fetch a public media link, such as Threads,
Instagram, Facebook, and TikTok, get a fresh link instead.
