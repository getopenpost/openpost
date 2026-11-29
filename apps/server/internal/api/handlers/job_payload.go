package handlers

import "github.com/uptrace/bun"

// The bun.DB parameters are unused; callers in files owned by other v8 tasks
// still pass one.

func publishPublicationJobPublicationIDWhere(_ *bun.DB) string {
	return "type = ? AND scope_id = ?"
}

func primaryPublishPublicationJobWhere(_ *bun.DB) string {
	return "type = ? AND scope_id = ? AND COALESCE(payload ->> 'action', '') = ''"
}

// aliasedPrimaryPublishPublicationJobWhere qualifies every jobs column so the
// predicate stays unambiguous when joined with tables sharing column names.
func aliasedPrimaryPublishPublicationJobWhere(_ *bun.DB, alias string) string {
	return alias + ".type = ? AND " + alias + ".scope_id = ? AND COALESCE(" + alias + ".payload ->> 'action', '') = ''"
}

func replyPublishPublicationJobWhere(_ *bun.DB) string {
	return "type = ? AND scope_id = ? AND payload ->> 'action' = 'reply'"
}

// jobPayloadTextExpr reads one top-level payload key as text. The key is a
// compile-time constant at every call site.
func jobPayloadTextExpr(_ *bun.DB, key string) string {
	return "(payload ->> '" + key + "')"
}
