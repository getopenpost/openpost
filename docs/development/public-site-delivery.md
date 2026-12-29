# Public-site artifact delivery

The `public-site` CI job builds marketing and documentation together, then composes them at `/` and `/docs`. On pushes to `main`, CI seals the candidate as `public-site-qualified-SHA-ATTEMPT` and retains it for 90 days. A separate job checks reproducibility when public inputs change or the push history is uncertain. Scheduled and manual CI always run that proof.

After a successful run, `Public site delivery` checks the repository, workflow, event, source, producer attempt and configuration. The source must be on `main`. Partial reruns can reuse a successful producer unless a newer attempt failed. A run without a public candidate has nothing to deploy.

Pushes limited to `CHANGELOG.md` and `docs/changes/` skip CI. A push that changes `CHANGELOG.md` triggers delivery directly. When the entire push is bookkeeping, delivery builds the exact recording commit and checks the output contracts once. Fragment-only pushes do not trigger delivery. Mixed pushes use the CI candidate. Delivery builds do not restore shared Actions caches.

Within a build, the generated OpenAPI, media limits and CLI reference share a
content-addressed cache that validates every restored output. Generator source,
configuration, module inputs, toolchain and actual Go/embed dependencies invalidate
it. Deployment run IDs and revisions do not enter these version-independent
generators. Runtime artifact revisions remain part of their build inputs.

## Configuration and cutover

Provision repository secret `CLOUDFLARE_API_TOKEN` with Pages Edit for the owning
account, and variable `CLOUDFLARE_ACCOUNT_ID`. The token belongs only to the deploy
job. Public PostHog configuration and source-map settings must match the producer;
secret values never enter manifests. Missing or changed configuration fails closed.

Automatic delivery is enabled by repository variable
`OPENPOST_PUBLIC_SITE_DELIVERY_ENABLED=true`. Keep it disabled until preview,
browser symbolication, production and rollback checks pass. Disable Cloudflare's
automatic Git builds after cutover so hosting uploads CI's bytes without rebuilding.
Cloudflare documents this workflow for existing
[Git-integrated projects](https://developers.cloudflare.com/pages/configuration/git-integration/).

Dispatch `Public site delivery` on `main` with `delivery=retain`, `preview` or `production`. Without rollback inputs, each dispatch builds and qualifies a new candidate. To deploy the exact bytes from a preview, first check its revision against production. Reuse its [retained artifact](#rollback) only when you intend to bypass the normal ancestry check. The deploy job verifies all file hashes before upload. Its HTTP checks sample marketing, docs, changelog, discovery and assets. Use [the deployment proof](../operations/cloudflare-edge-plan.md) to check headers, redirects and Cloudflare deployment metadata.

Production delivery requires the current production commit or its exact Git tree to appear in the candidate's history. Delivery runs serialize. An explicit rollback bypasses that ancestry check but preserves integrity and configuration checks.

## Rollback

Record the successful delivery run ID, original full source SHA and manifest
digest. Dispatch with all three `rollback_run`, `rollback_source` and
`rollback_digest`, plus `delivery=preview` or `production`. The workflow downloads
that run's retained artifact without rebuilding, verifies its trusted workflow
provenance, source, digest and current configuration, then uploads and checks it.
Expired artifacts or incompatible configuration require a newly qualified build.
Rollback restores the original content, including its changelog.

## Release scheduling

The [release workflow](releases.md) requires successful `main` CI for the exact tagged SHA. Creating a tag does not launch a second CI run or cancel the original one. Each `main` push keeps its own run so it can qualify that revision independently.
