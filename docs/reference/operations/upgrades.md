# Upgrades

OpenPost uses SemVer. Read the [release notes](https://github.com/getopenpost/openpost/releases/latest) before every upgrade. A major version can require changes to your setup. Minor and patch releases stay compatible.

Upgrading from v7? Follow [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8). v8 moves your data to PostgreSQL, and starting v7 again afterwards does not undo that, so back up `/data` first.

Before changing the image tag or binary, record the current release and [back up the database, media and secrets](backups.md#what-to-back-up). Make sure you can recover the original `OPENPOST_ENCRYPTION_KEY`.

## Docker Compose

The default `all` role starts bundled PostgreSQL and applies migrations at startup. The running container holds an exclusive lock on the database directory. Do not start a second `migrate` container against that volume.

Set the new image tag in your Compose file, then run these commands.

```bash
docker compose pull openpost
docker compose up -d openpost
docker compose logs --tail=100 openpost
```

## External PostgreSQL

With `OPENPOST_DATABASE_URL` set, the `all` role also migrates automatically. To run migrations explicitly with the Compose service named `openpost`, use the new image against the same external database.

```bash
docker compose pull openpost &&
  docker compose stop openpost &&
  docker compose run --rm openpost ./openpost migrate &&
  docker compose up -d openpost
```

If you run separate `web` and `worker` processes, stop both and run `./openpost migrate` once with the new release. Start both processes only after it succeeds. They check the schema at startup and refuse to run if migrations are missing.

## Checklist

- Self-hosted registration closes after the first account. Set `OPENPOST_DISABLE_REGISTRATIONS=false` only if you want public signups.
- Check that `/api/v1/ready` returns HTTP 200.
- Check scheduled posts, Activity, and recent logs.

## Roll back

Stop OpenPost and [restore the matching pre-upgrade backup](backups.md#restore-process) with the previous release and original encryption key. Switching images alone leaves the upgraded database in place. An older binary rejects migrations it does not recognize.

## Optional account features after upgrade

Direct messages, Comments and replies, Analytics, and Grow are optional and per connected account. New accounts start with each feature off. Manage supported features in the Account details drawer under **Settings → Workspace → Social accounts**. Existing accounts keep their current behavior: previous Inbox opt-ins become Direct messages choices, current Analytics and Engagement behavior remains enabled, Grow becomes enabled only where OpenPost already has stored Grow sync state, and other accounts receive explicit off choices.
