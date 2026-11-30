# Upgrades

OpenPost uses SemVer. Read the [release notes](https://github.com/getopenpost/openpost/releases/latest) before every upgrade. A major version can require changes to your setup. Minor and patch releases stay compatible.

Upgrading from v7? Follow [Upgrade to v8](https://openpo.st/docs/self-hosting/upgrade-to-v8). v8 moves your data to PostgreSQL, and starting v7 again afterwards does not undo that, so back up `/data` first.

## Docker Compose

```bash
docker compose pull
docker compose run --rm openpost ./openpost migrate
docker compose up -d
docker compose logs -f openpost
```

The default `all` role also applies migrations for one-container self-hosting.
Running the explicit command first makes the release phase visible and is
required when `web` and `worker` run as separate processes.

## Checklist

- Read the changelog
- Back up the database, media, and secrets together
- Pull the new image or binary
- Restart OpenPost
- Self-hosted registration closes after the first account. Set `OPENPOST_DISABLE_REGISTRATIONS=false` only if you want public signups.
- Check `/api/v1/ready`
- Check scheduled posts, Activity, and recent logs

## Optional account features after upgrade

Direct messages, Comments and replies, Analytics, and Grow are optional and per connected account. New accounts start with each feature off. Manage supported features in the Account details drawer under **Settings → Workspace → Social accounts**. Existing accounts keep their current behavior: previous Inbox opt-ins become Direct messages choices, current Analytics and Engagement behavior remains enabled, Grow becomes enabled only where OpenPost already has stored Grow sync state, and other accounts receive explicit off choices.
