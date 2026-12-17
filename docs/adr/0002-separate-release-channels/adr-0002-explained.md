# 0002 explained: a fast lane and a safe lane for new versions

Technical record: [adr-0002-decision.md](adr-0002-decision.md) · Diagram: [adr-0002-visual.svg](adr-0002-visual.svg)

![How a new version reaches people today and after this ADR](adr-0002-visual.svg)

## In one paragraph

Today every new OpenPost version goes to everyone at the same moment: the Hosted service, the GitHub release page and every self-hosted installation that follows `latest`. This proposal splits that into three lanes. **Edge** is every new change, for developers. **Beta** is a test version that Hosted and volunteers run first. **Stable** is the version that has proven itself, and only stable becomes `latest`. Hosted can keep moving fast while people running their own server get fewer, safer updates.

## Why this matters

- **Ten versions in 31 hours.** Between 30 November and 1 December 2026, ten versions became `latest`, including two major versions and a database change that cannot be undone by going back.
- **Hosted can recover, self-hosters often can't.** On Hosted, the maintainer watches the update and can fix problems straight away. Someone running OpenPost at home or for a small company finds problems only after their install has updated, and may not have a recent backup.
- **Many installs follow `latest` by default.** Copied setup files, the Umbrel app and automatic updaters all pick up every new version.

## Today vs. after this ADR

|                                  | Today                     | After this ADR                                            |
| -------------------------------- | ------------------------- | --------------------------------------------------------- |
| What `latest` means              | The newest version        | The newest **stable** version                             |
| How Hosted gets updates          | Every version             | Every test version (beta), plus extra updates when needed |
| How self-hosters get updates     | Every version, right away | Stable versions only, after they've been tested           |
| Where to try new versions early  | Nowhere separate          | `beta` (test versions) or `edge` (every change)           |
| Fixed version numbers like `9.1` | Not available             | `latest`, `9` and `9.1` always point to tested versions   |

## The options

1. **Three lanes: edge, beta and stable (recommended).** Built on the existing release process; only the labels on the images change.
2. **Separate long-lived branches for development and testing.** Every fix has to be copied between branches, and they drift apart over time.
3. **One lane, but release less often.** Depends on discipline rather than automation, and slows Hosted down too.
4. **Just tell people to pin a version.** Helps people who read the documentation, but not automatic updaters or copied setup files.

## Trade-offs

- Self-hosters wait longer for new features. In return, those features have run on Hosted and on test installs first.
- The release tools need to understand test versions, for example `9.2.0-rc.1`. Today they only understand stable numbers.
- The npm packages (CLI, SDK and the n8n integration) need the same split: test versions under `next`, stable versions under `latest`. As with the images, `latest` never moves back to an older version; a fix for an older line gets its own tag, such as `latest-1.2`.

## Terms used

- **Channel / lane:** a stream of versions meant for a particular group of users.
- **Image:** the packaged OpenPost program that Docker downloads and runs.
- **Tag (such as `latest` or `9.1`):** a name pointing to a specific image. Following `latest` means you automatically get whatever it points to.
- **Release candidate (rc):** a test version that may become the next stable version.
- **Hosted:** the OpenPost service run by the maintainer, as opposed to self-hosted installations.
- **Digest:** a unique fingerprint of an image, which proves that the tested image and the published image are exactly the same.
- **npm dist-tag:** the npm equivalent of an image tag, such as `latest` or `next`.

## Decisions to make

1. Accept the three lanes, with only stable moving `latest`.
2. Accept that Hosted deploys every release candidate, and that you can still deploy extra edge builds to Hosted whenever you want.
3. Choose whether npm packages follow the same split.
