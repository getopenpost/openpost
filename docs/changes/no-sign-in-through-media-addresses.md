### Security

- Media addresses no longer accept a sign-in or API token as `?token=`, because addresses end up in logs and browser histories. Send the token in the `Authorization` header. Signed links that OpenPost creates keep working.
