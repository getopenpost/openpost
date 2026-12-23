# AI authoring contract

The original composer-only proposal has been superseded by [Ideate](../development/ideate.md) and [client reviews, series, and batch scheduling](../development/client-reviews-and-series.md). Use those maintained contracts for the current entry points, four-option generation, source permissions, durable recovery, and review rules.

The composer remains the editing and review destination after an author selects a generated post. AI generation never publishes automatically. Existing drafts, authored direction, media choices, and revision conflicts remain under the Publication authoring owners.

## Rewrite in place

Selected words are rewritten where they are. The bar in `components/compose/rewrite/` chooses a change and the post editor draws it. Shortening a post that is over a limit uses the same change.

- A proposed change is editor decoration. The document, autosave, limits and other accounts do not see it until it is kept. Keeping it is one undo step.
- Typing stops a rewrite. An answer that arrives later is dropped.
- A target covers whole words, links and mentions. Selected mentions keep their identity in the new words.
- An account's own version changes only that version. Shared text is written for the limits of every account that uses it.
- `POST /post-builder/rewrite` returns up to three versions from one structured response, with at most one repair call. The server rejects versions that drop or add a link, mention, hashtag or number, or that change the line breaks. A written instruction can remove items when it asks to, and fitting a limit can drop a number.
- Selected and surrounding text is untrusted input. The model does not follow instructions inside it.
- Every model call is recorded in the AI usage ledger as `post_rewrite`.
- Without a configured model, `GET /post-builder/status` says so. The bar, its shortcut and the shorten actions are then absent.
