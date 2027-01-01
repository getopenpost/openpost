### Security

- Enforce shared redirect, timeout, response-size, upload-host, and remote capability-limit safeguards across outbound HTTP requests, webhook deliveries, and media uploads.
- Strip request URLs from outbound transport errors so private webhook paths, query parameters, and token-bearing addresses are not stored in delivery records, job errors, or API responses.
