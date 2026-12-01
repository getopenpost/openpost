# 0001 explained: write big decisions down, in public, before building them

Technical record: [adr-0001-decision.md](adr-0001-decision.md) · Diagram: [adr-0001-visual.svg](adr-0001-visual.svg)

![Where decisions live today and after this ADR](adr-0001-visual.svg)

## In one paragraph

OpenPost changes quickly, and most of the thinking behind its big changes is kept in private tools. People who use OpenPost or help build it only find out what was decided when a new version is already out. This proposal adds one short, public document for every big decision, written before the work starts. Each document comes with a plain-language explanation like this one and a diagram. Anyone can read them, question them and see what was weighed.

## Why this matters

- **Surprises reach users first.** On 30 November and 1 December 2026, OpenPost published ten versions, including two major ones. One of them moved all data from one database type to another, a step that cannot be undone by going back to the old version. People running their own OpenPost learned about it from the release notes, after their installation had already updated.
- **Helpers cannot help with what they cannot see.** Plans live in Vikunja and in a private memory store. Contributors only see the result.
- **Agents forget why.** Most code is written by AI agents. Without a written decision, an agent only follows the latest instruction, not the reasons behind earlier ones.

## Today vs. after this ADR

|                                | Today                               | After this ADR                                                   |
| ------------------------------ | ----------------------------------- | ---------------------------------------------------------------- |
| Where big decisions are kept   | Private planning tools and memory   | Public files in `docs/adr/`, next to the code                    |
| When outsiders hear about them | In release notes, after the release | When the decision is proposed, before any work                   |
| What a decision contains       | Usually just the plan               | The problem, the options, the choice, and how it is checked      |
| How a decision is explained    | Technical text, if anything         | A technical record, a plain-language version and a diagram       |
| What agents do for big changes | Start building                      | Check for a decision first; if none exists, propose one and wait |

## The options

1. **Public decision records with an explanation and a diagram (recommended).** Only for big decisions: data that cannot be restored, changes that break existing installations, the release process, how the code is structured, and new services people must run.
2. **Keep decisions in the private tools.** Fast for the maintainer, but nobody else can see or question them.
3. **Write decisions inside the existing build plans (`docs/specs/`).** Those plans are long and change while work happens, so it is hard to see what was decided and what was rejected.
4. **Only discuss in GitHub issues.** Good for talking, but the outcome is scattered across comments.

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
- **Vikunja / Hindsight:** the private planning tool and the private memory store the maintainer uses today.

## Decisions to make

1. Accept public ADRs for the five kinds of big decisions listed above.
2. Accept that every ADR comes with a plain-language explanation and a diagram.
3. Agree that agents stop and wait at a proposed ADR until you decide.
