# 0001 explained: write big decisions down, in public, before building them

Technical record: [adr-0001-decision.md](adr-0001-decision.md) · Diagram: [adr-0001-visual.svg](adr-0001-visual.svg)

![Where decisions live today and after this ADR](adr-0001-visual.svg)

## In one paragraph

OpenPost changes quickly, and the thinking behind its big changes is spread across issues, build plans and commits. People who use OpenPost or help build it only find out what was decided when a new version is already out. This proposal adds one short, public document for every big decision, written before the work starts. Each document comes with a plain-language explanation like this one and a diagram. Anyone can read them, question them and see what was weighed.

## Why this matters

- **Surprises reach users first.** On 30 November and 1 December 2026, OpenPost published ten versions, including two major ones. One of them moved all data from one database type to another, a step that cannot be undone by going back to the old version. People running their own OpenPost learned about it from the release notes, after their installation had already updated.
- **Decisions are hard to find.** Work is planned and discussed in GitHub issues and long build plans. What was finally decided, and what was rejected, is spread across comments, plans and commits, and is hard to find once an issue is closed.
- **Agents forget why.** Most code is written by AI agents. Without a written decision, an agent only follows the latest instruction, not the reasons behind earlier ones.

## Today vs. after this ADR

|                                | Today                                | After this ADR                                                   |
| ------------------------------ | ------------------------------------ | ---------------------------------------------------------------- |
| Where big decisions are kept   | Spread across issues, specs, commits | Public files in `docs/adr/`, next to the code                    |
| When outsiders hear about them | In release notes, after the release  | When the decision is proposed, before any work                   |
| What a decision contains       | Usually just the plan                | The problem, the options, the choice, and how it is checked      |
| How a decision is explained    | Technical text, if anything          | A technical record, a plain-language version and a diagram       |
| What agents do for big changes | Start building                       | Check for a decision first; if none exists, propose one and wait |

## The options

1. **Public decision records with an explanation and a diagram (recommended).** Only for big decisions: data that cannot be restored, changes that break existing installations, the release process, how the code is structured, and new services people must run.
2. **Write decisions inside the existing build plans (`docs/specs/`).** Those plans are long and change while work happens, so it is hard to see what was decided and what was rejected.
3. **Keep deciding in GitHub issues.** Good for talking and already where work is tracked, but the outcome is scattered across comments and hard to find once the issue is closed.

## Trade-offs

- Big changes take one extra step before work starts: writing three short files and waiting for a decision.
- Small changes, bug fixes and normal features do not need any of this.
- Older decisions are not written up after the fact. They get a record only when someone revisits them.

## Terms used

- **ADR (architecture decision record):** a short document that records one important technical decision, why it was made and what was considered.
- **Proposed / Accepted:** a proposed ADR is open for discussion; an accepted ADR has been approved by a maintainer and may be built.
- **Maintainer:** the person who decides what goes into OpenPost.
- **Agent:** an AI assistant that writes code for the project.
- **Self-hoster:** someone who runs OpenPost on their own server instead of using the Hosted service.
- **Release notes:** the list of changes published with every new version.
- **GitHub issue:** a public discussion thread where work is proposed, planned and tracked.
- **Spec (`docs/specs/`):** a build plan for a larger change: what to build and what not to build.

## Decisions to make

1. Accept public ADRs for the five kinds of big decisions listed above.
2. Accept that every ADR comes with a plain-language explanation and a diagram.
3. Agree that agents stop and wait at a proposed ADR until you decide.
