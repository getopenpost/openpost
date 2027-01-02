---
description: Who owns each security decision in OpenPost, and which check fails when new code goes around the owner.
---

# Security boundaries

Each decision below has one owner. New code calls the owner, and a test or linter rule fails when it doesn't. When such a check fails, move the code to the owner. An exception belongs in the list next to the check, with its reason.

The linter also catches the general patterns that have no owner here, such as weak random numbers, cookies without their flags and SQL put together from text (`gosec`). An exception names its rule and says why the line is safe.

## Who is asking

| You are adding                                     | Use                                                                                                                                                                 | Fails without it                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| An API operation                                   | A class in `internal/api/config.go`: `public`, `workspace`, `organization`, `person` or `instance`. Browser-only ones also declare `middleware.SessionOnlySecurity` | `TestEveryOperationIsClassifiedAndMatchesDeclaredSecurity`                               |
| A route outside Huma                               | `cmd/openpost/plain_routes.go`, with a caller limit, a sign-in or a written reason                                                                                  | `TestPlainRoutesSayWhatLimitsStrangers`, for the routes in that file                     |
| A way to sign in                                   | `finishSignIn` with a `secondfactor.Answer`. A sign-in that doesn't ask for the second factor needs its own named constructor                                       | `TestOnlyReviewedSignInsSettleTheSecondFactor`                                           |
| Proof of an email address                          | `internal/emailproof`                                                                                                                                               | `TestOnlyProofsVerifyAnAddress`                                                          |
| A token, session or approval                       | Hold the person's row with `services/credentialguard`, and check the sign-in it rests on in the same transaction                                                    | `TestNoSessionWithoutAnAnswer` for sessions. Review the others                           |
| A table or column with a secret                    | An entry in `services/secretlifecycle/register.go`: what ends the secret, and what an account recovery does to it                                                   | `TestEverySecretColumnDeclaresWhoEndsIt`, `TestAnAccountRecoveryEndsWhatTheRegisterSays` |
| A way to change a password, or to take access away | `services/accountaccess`, the only writer of `users.password_hash`                                                                                                  | `TestOnlySetPasswordChangesAStoredPassword`                                              |
| The ID of a connected account                      | A `platform.Identity`, made from the network's answer to the credential that will be stored. See [Verified identity](platform-adapters.md#verified-identity)        | `TestEveryProviderClassifiesItsIdentity`                                                 |

## Work that runs later

An actor comes from authentication or from a stored authority, never from fields put together by hand (`TestActorsComeFromAuthenticationOrRestoration`). Choose by what the stored authority is for:

- **Work someone already asked for**, such as a build or a workflow step: `WorkSnapshot` when it is accepted, `AuthorizeStored` before each step. It follows the person's membership, role and plan, and goes on after they sign out.
- **A credential presented later**, such as an upload ticket: `CredentialSnapshot` and `Restore`. It ends with the session or token behind it.
- **Consent exchanged for a credential**, such as a device code: `AuthorizeTokenGrant`, which checks the sign-in rules again.

A temporary failure never throws away someone's file or paid result. Answer 429 or 503 and keep the ticket or receipt.

## What a connected app reaches

An installed app works with the accounts it was given. `services/externalapps` decides what that means for a post, job, event or comment. Handlers read accounts through `requestAccounts` (`TestHandlersReadAccountsThroughOneDoor`), and every MCP tool and delegated operation has an entry in `handlers/external_app_reach_test.go`. See [What an application sees](external-applications.md#what-an-application-sees).

## Files

- A client gets a write address only for a `mediastore.IncomingKey` or for the parts of an open multipart upload. Nothing trusts the bytes behind one. Completion copies them to a sealed object that no client can write, and checks that copy.
- Read stored media through `mediastore.OpenMedia`, `OpenMediaAt` or `CheckMedia`, from a row loaded with `file_hash` and `size`. They refuse an object that changed.
- Reserve an object the server writes with `medialifecycle.ReserveUploadObject`, and `Adopt` it in the transaction that points the row at it. An abandoned one is then cleaned up.

## Content and addresses from elsewhere

| You are adding                              | Use                                                                                                                                                                   | Fails without it                                            |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| A request to another server                 | `internal/netguard`. See [Outbound HTTP](backend.md#outbound-http)                                                                                                    | `golangci-lint`, `TestOutboundConnectionsGoThroughNetguard` |
| An upload address a network returned        | `uploadTarget` in `internal/platform`                                                                                                                                 | `upload_security_conformance_test.go`                       |
| A picture                                   | `internal/imageprepare` with a `Caller`. It decodes in a worker process with its own memory limit                                                                     | `golangci-lint`                                             |
| Video or audio                              | `internal/mediatools`, the only owner of ffmpeg and ffprobe                                                                                                           | `golangci-lint`                                             |
| HTML, a feed or a CSS selector              | `internal/webhtml`. See [Reading outside web pages](backend.md#reading-outside-web-pages)                                                                             | `golangci-lint`                                             |
| A body of unknown length                    | `bounded.Prefix`, or stream it                                                                                                                                        | `golangci-lint`                                             |
| Text or JSON a workflow builds              | `internal/bytebudget`, before the memory is used. The limits are in `services/workflows/limits.go`                                                                    | `golangci-lint`                                             |
| An address in an API response               | `weblink.Link` for a link we show, `weblink.Target` for a page we open                                                                                                | `TestAddressesOthersChooseHaveACheckedType`                 |
| A link or redirect in an app or on the site | `lib/leave-app.ts` in the web app, `lib/web-address.ts` on the public site, `lib/open-link.ts` on the phone. `goto` takes a fixed path, `resolveAppPath` or `ownPath` | `bun run check -- ui-consistency`                           |
| A page people reach from a link             | Only reads while it opens. Changes wait for a click                                                                                                                   | `link-pages-read-only-on-open.svelte.test.ts`               |
| A transition or effect someone made         | `readDefinition` and `registerDefinition` in `lib/video-editor/definitions/`                                                                                          | The type of a checked definition                            |

Go tests reach only the machine they run on. `internal/netguard` refuses every other address while tests run.

## Limits and money

- A rate limit takes a `ratelimit.Caller` from `middleware.NetworkCaller` or `UserCaller`, never a string. List a new public operation in `publicOperations` with its limit, or with the reason it needs none (`TestPublicOperationsLimitEveryCaller`). Pay for quota that everyone shares, such as stock photo searches, through `Limiter.Spend`.
- A list of documents names its columns and has a limit. Load whole documents one at a time (`TestDocumentListQueries`).
- Hold memory for an upload only while its bytes are processed.
- Paid AI clients are built in `cmd/openpost/main.go` through `ai.Account`, and nowhere else (`TestPaidClientsAreBuiltOnlyAtStartup`). Every call names who pays through `aiusage`, or is marked `ai.OperatorWork`. See [AI allowance](billing-and-usage.md#ai-allowance).
- A network that charges for reads uses `usage.ReserveProviderRequest` and `SettleProviderRequest`.

## The browser

Every key, database, folder and cache says in the privacy inventory what signing out does to it (`bun run check -- legal-policy`). Wait for the account change before loading a Workspace. See [Browser storage](frontend.md#browser-storage).

## Failures

- A handler that asks another service reports its failure through `outsideCall`, which answers 424. Code 501 `not_set_up` means this installation lacks the feature. Any other 5xx is our own mistake and is reported.
- Give `huma.Error500InternalServerError` the cause. It goes to the log and never to the caller.
- When a service refuses OpenPost's own account, its client tells `Reporter.ServiceRefused`. People read that the service is unavailable, never advice about keys.
- Errors a browser reports although nothing failed are listed once, in `packages/telemetry/src/not-failures.ts`.
