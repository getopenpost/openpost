# 0005 explained: changes that break things get warning time

Technical record: [adr-0005-decision.md](adr-0005-decision.md) · Diagram: [adr-0005-visual.svg](adr-0005-visual.svg)

![How breaking changes ship today and after this ADR](adr-0005-visual.svg)

## In one paragraph

Some changes break existing installations or change data in a way that cannot be undone. Examples are removing a setting people rely on, or converting the database to a new format. Today such a change can be written, released and installed everywhere within hours. This proposal treats these changes differently. They are decided in a public ADR first, announced one stable version ahead with a warning, and added only at the start of a release cycle, so they spend the full test period on beta. Each one comes with upgrade instructions that the build checks are required to see.

## Why this matters

- **v8 went live 13 hours after its plan.** The plan to move OpenPost to a different database was written on 29 November 2026. About 13 hours later, v8 was what everyone on `latest` received.
- **Going back does not help.** The v8 release notes say so themselves: starting the old version again does not undo the move.
- **The careful part already exists.** The v8 upgrade stops safely, without changing anything, when it finds data it cannot convert. What was missing was time and notice, not care.

## Today vs. after this ADR

|                                     | Today                               | After this ADR                                         |
| ----------------------------------- | ----------------------------------- | ------------------------------------------------------ |
| Who decides a breaking change       | Whoever writes it                   | A maintainer, through a public ADR                     |
| Warning before a setting disappears | None                                | One stable version that shows a warning when it starts |
| When it can be added                | Any day                             | Only before the next test version is prepared          |
| How long it is tested               | Until the next release, maybe hours | The full beta period, plus the upgrade test            |
| Upgrade instructions                | Written when someone remembers      | Required; the build fails without them                 |
| Major versions per cycle            | Any number (v8 and v9 in two days)  | At most one                                            |

## The options

1. **Decide, announce, then land at the start of a cycle (recommended).**
2. **Rely on release notes.** They arrive when the change already ships.
3. **Never make changes that cannot be undone.** Unrealistic: the v8 move removed a lot of complexity.
4. **Keep supporting the previous major version for a while.** Kinder to users, but too much work for one maintainer right now. Worth revisiting later.

## Trade-offs

- Breaking work has to be planned around the date of the next test version.
- Normal work is not affected.
- Major versions become rarer, and each one means more.

## Terms used

- **Breaking change:** a change that makes an existing installation, setting or integration stop working as before.
- **Destructive migration:** a database change that converts or removes data so that the old version can no longer read it.
- **Deprecation warning:** a message saying that something will be removed in a future version, so people can prepare.
- **Major version:** the first number in a version such as `9.1.0`. Changing it signals breaking changes.
- **Guard:** a check that stops an upgrade safely before it changes anything, when something is not right.
- **`changes/` fragment:** a small file describing a change for the release notes. Here it must include upgrade instructions.
- **Backport:** copying a fix into a release that is already being tested. Breaking changes are never allowed in this way.

## Decisions to make

1. Accept that breaking changes and destructive migrations need an ADR first.
2. Accept the one-stable-version warning period for removed settings.
3. Accept at most one major version per release cycle.
