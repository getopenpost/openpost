### Security

- An organization's sign-in provider now creates accounts only for email domains that organization has verified. If yours creates accounts on first sign-in, check **Verified domains** in the organization's single sign-on settings. People who are already linked keep signing in.
- The issuer of an organization's sign-in provider can no longer change while people are linked to it. Add the new issuer as another provider instead. The client ID and secret can still change.
- Upgrading marks an address as unverified when an organization's provider created the account outside its verified domains. Those people can still sign in.
- Confirming an email code no longer replaces the second factor. Accounts with an authenticator app or a passkey are asked for it before they are signed in.
