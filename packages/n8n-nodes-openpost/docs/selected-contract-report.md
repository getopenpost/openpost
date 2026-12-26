# Selected OpenPost automation contract

Generated from the canonical OpenAPI `x-openpost-automation` metadata.

- Source version: 1.0.0
- Actions emitted: 27
- Checksum: 8088d20c361f651963e2d66165f8f745c31d232c4fb2215f192bd6fbe49abfe8

## Actions

| Resource         | Operation               | OpenAPI operation                                          | Effect          | Retry                | Idempotency |
| ---------------- | ----------------------- | ---------------------------------------------------------- | --------------- | -------------------- | ----------- |
| Workspace        | Get Many                | list-workspaces                                            | query           | transient            | none        |
| Account          | Get Many                | list-accounts                                              | query           | transient            | none        |
| Account          | Get Destination Options | get-account-destination-options                            | query           | transient            | none        |
| Account          | Lookup Mentions         | lookup-account-mentions                                    | query           | transient            | none        |
| Account          | Get Provider Readiness  | get-provider-readiness                                     | query           | transient            | none        |
| Social Set       | Get Many                | list-social-sets                                           | query           | transient            | none        |
| Social Set       | Get                     | get-social-set                                             | query           | transient            | none        |
| Posting Schedule | Get Next Available Slot | get-next-available-slot                                    | query           | transient            | none        |
| Media            | Get Many                | list-media                                                 | query           | transient            | none        |
| Media            | Upload Binary           | create-media-upload-session, complete-media-upload-session | local-mutation  | idempotent-transient | required    |
| Post             | Get Many                | list-publications                                          | query           | transient            | none        |
| Post             | Create                  | create-publication                                         | local-mutation  | idempotent-transient | required    |
| Post             | Get                     | get-publication                                            | query           | transient            | none        |
| Post             | Update                  | update-publication                                         | local-mutation  | idempotent-transient | required    |
| Post             | Set Variants            | upsert-publication-renditions                              | local-mutation  | idempotent-transient | required    |
| Post             | Validate                | validate-publication                                       | query           | transient            | none        |
| Post             | Schedule                | schedule-publication                                       | local-mutation  | idempotent-transient | required    |
| Post             | Cancel                  | cancel-publication                                         | local-mutation  | idempotent-transient | required    |
| Post             | Publish Now             | publish-publication-now                                    | external-action | idempotent-transient | required    |
| Post             | Retry Failed Variants   | retry-failed-publication-renditions                        | external-action | idempotent-transient | required    |
| Post             | Get Events              | list-publication-events                                    | query           | transient            | none        |
| Tracked Link     | Get Many                | list-tracked-links                                         | query           | transient            | none        |
| Tracked Link     | Create                  | create-tracked-links                                       | local-mutation  | idempotent-transient | required    |
| Tracked Link     | Update                  | update-tracked-link                                        | local-mutation  | never                | none        |
| Tracked Link     | Get QR Code             | get-tracked-link-qr                                        | query           | transient            | none        |
| Tracked Link     | Get Report              | get-link-report                                            | query           | transient            | none        |
| Job              | Get                     | get-job                                                    | query           | transient            | none        |

## Findings

- warning: selector-metadata-missing: get-link-report relies on n8n presentation metadata for publication_id; the automation catalog does not provide a selector hint.
