### Removed

- Identity providers no longer offer a sign-in handoff to phone apps (`/auth/oidc/handoff`, the `native` option and `OPENPOST_OIDC_NATIVE_CALLBACK_URL`). No OpenPost app used it, and a prepared link could pass someone's one-time sign-in code to another app on their phone. A saved value for the setting is ignored.
