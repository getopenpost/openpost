# 0003 explained: test the upgrade people actually do

Technical record: [adr-0003-decision.md](adr-0003-decision.md) · Diagram: [adr-0003-visual.svg](adr-0003-visual.svg)

![What is tested today and what this ADR adds](adr-0003-visual.svg)

## In one paragraph

When you update a self-hosted OpenPost, the new version starts on your existing data. That moment, an old installation full of posts, accounts and settings meeting a new version, is never tested before release today. The tests check the database upgrade code in isolation, and check that a new version starts on an empty installation. This proposal adds an automatic test that does what users do: run the previous version, fill it with realistic data, then start the new version on that same data and check that everything is still there. A version may only become stable when this test passes.

## Why this matters

- **The v8 promise was never checked end to end.** The v8 plan promised a "zero-touch upgrade" for existing users, but no test started the real v8 image on data written by a real v7 installation.
- **The first real test happens on a user's server.** If something goes wrong, the user finds out, not the project.
- **Some upgrades cannot be undone.** If an upgrade damages data, going back to the old version does not repair it.

## Today vs. after this ADR

|                                            | Today                  | After this ADR                                                    |
| ------------------------------------------ | ---------------------- | ----------------------------------------------------------------- |
| Database upgrade code                      | Tested on sample data  | Still tested on sample data                                       |
| New version on an empty install            | Tested                 | Still tested                                                      |
| New version on the previous version's data | Not tested             | Tested automatically for every test version and every night       |
| Installs with their own database server    | Not tested             | Tested as a variant                                               |
| Upgrading from much older versions         | Not tested             | Tested from the oldest version that should still upgrade directly |
| What blocks a stable release               | Nothing about upgrades | A failed upgrade test                                             |

## The options

1. **An automatic upgrade test as a release gate (recommended).** Start the previous stable version, add data, upgrade, and check.
2. **Rely on the existing code tests.** They stay, but they do not run the real program the way a user does.
3. **Test only on Hosted.** Hosted is one setup, upgraded one version at a time, so it misses the variety of self-hosted installs.
4. **Rely on beta users to report problems.** Still useful, but problems surface after people are already affected.

## Trade-offs

- Each release check takes a few minutes longer.
- The test data must grow with the product. A new kind of content that the test does not create is not checked until someone adds it.
- Intentional refusals, such as an upgrade that stops when it finds data it cannot convert, need their own test case to prove the refusal works.

## Terms used

- **Upgrade:** starting a newer version of OpenPost on an existing installation's data.
- **`/data` volume:** the folder on your server where OpenPost keeps its database and files.
- **Migration:** the code that changes the database layout when a new version starts.
- **Smoke test:** a quick check that a program starts and responds.
- **Gate:** a check that must pass before the next step, here before a version becomes stable.
- **Bundled vs. external PostgreSQL:** the database that comes inside the OpenPost image, versus a database server you run separately.
- **Fixture:** prepared sample data used by tests.

## Decisions to make

1. Accept the upgrade test as a requirement for every stable release.
2. Choose which upgrade paths to cover first: at least the previous stable version, with the bundled and external database.
3. Choose how far back direct upgrades must keep working (for v8 and v9: from v7.0.0).
