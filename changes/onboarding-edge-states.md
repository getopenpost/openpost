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
