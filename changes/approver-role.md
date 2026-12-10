### Changed

- The Client workspace role is now called Approver, and the Review-only client access setting is now Review-only approver access. Rights are unchanged. Existing members, invitations and settings carry over; API and CLI callers must send `approver` instead of `client` for the role and `approver_review_only` instead of `client_review_only`.
