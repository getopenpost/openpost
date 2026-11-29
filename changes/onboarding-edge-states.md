### Fixed

- Server faults never show their internal cause (such as "sql: database is locked"). A busy database answers 503 with a retry hint, and sign-in limits say how long to wait.
- Accepting a workspace invitation twice, for example after a page reload, no longer reports that the invitation cannot be accepted.
- When a session ends mid-edit, the page and its unsaved text stay put. Signing in again from the dialog resumes the pending save, and the composer keeps unconfirmed text on the device until the server saves it.
- Saves that failed while offline retry when the connection returns.
- Sign-in and sign-up errors are translated and say how long to wait after too many attempts.
- Invitation links name the workspace and who invited you, prefill your email, and join without asking you to create a workspace first. Joining ends on "You joined <workspace>".
- The first-run composer connects an account in place and keeps the draft, and a disabled Queue next slot says why next to the button.
- A failed account connection shows its error once, in the dialog where it happened.
- Workspace editors see General and Posting schedule settings read-only, with a note that only admins can change them, instead of a form that fails on save.
- New workspaces default to the browser's timezone, shown and editable on the onboarding card.
- Sign-in copy uses sentence case and one verb pair (Sign in, Sign out). The password field has no fake placeholder, and the register checklist drops the maximum-length rule (still checked on submit).
- The work account block on sign-in shows only when an organization has single sign-on set up. Without email delivery, the forgot-password page tells you to ask your server admin instead of showing a form that cannot send.
- Error pages no longer show raw HTTP codes, and the media library says "No media yet" when it is empty.
- A new workspace can queue its first post before anyone sets up a posting schedule: Queue next slot uses the suggested daily times until a schedule exists.
- Checkout on a server without billing tells admins "Billing isn't configured on this server" with no retry, and sends everyone else back to the app.
- Primary navigation items are links, so they open in a new tab and are announced as links. /posts, /ideas, /automations and /compose open the pages they name.
- Onboarding, invitation and checkout pages use the app's default theme (font and accent) instead of switching themes before a workspace exists, and registering from an invitation joins that workspace instead of asking to create one.
- The self-hosted home page for signed-out visitors is the sign-in card with the logo, product name and both ways in, filling the screen.
