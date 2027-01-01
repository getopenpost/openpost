### Security

- OpenPost now reads every line of a repeated `X-Forwarded-For` header, so a proxy that adds its own line still gets each visitor counted by their real address.
