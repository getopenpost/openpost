// Package textsearch is the one way OpenPost matches words. It builds the
// predicates behind the indexes in schema 0031 and 0103, and repeats their
// folding in Go to rank a match and to quote the words around it.
//
// A predicate only uses its index when the column expression is the one the
// index was built on, so callers pass the indexed expressions below.
package textsearch

import (
	"strings"
	"unicode/utf8"
)

// The indexed text of each searchable table. The columns are unqualified, so
// use an expression where only its own table is in scope.
const (
	PostText    = "title || ' ' || source_text"
	SegmentText = "title || ' ' || body || ' ' || description"
	// VersionText is what one account publishes: its post and the comment under it.
	VersionText = SegmentText + " || ' ' || " + FirstComment
	CommentText = "body || ' ' || author_name || ' ' || author_handle"
	MessageText = "body"
	// ConversationText finds a conversation by its person or its last message.
	ConversationText = "counterpart_name || ' ' || counterpart_handle || ' ' || last_message_preview"
	NoteText         = "text || ' ' || draft_text || ' ' || source_excerpt || ' ' || source_author || ' ' || translate(source_url, '/.:-_=&#%+', '          ')"
	MediaText        = "coalesce(alt_text, '') || ' ' || translate(coalesce(original_filename, ''), '/.:-_=&#%+', '          ')"
	LinkText         = "title || ' ' || campaign || ' ' || tags::text || ' ' || translate(domain || ' ' || slug || ' ' || destination, '/.:-_=&#%+', '          ')"
)

// FirstComment is the comment an account adds under its post.
const FirstComment = "coalesce(settings_json ->> 'first_comment', '')"

// OwnVersion marks the rendition segments whose text differs from the post's.
// Only those are indexed: the others repeat it.
const OwnVersion = "(body_override IS NOT NULL OR title_override IS NOT NULL OR description_override IS NOT NULL OR source_overrides_json <> '[]' OR settings_json ->> 'first_comment' IS NOT NULL)"

// PostParts matches publications by a later thread part or by the text of one
// network. id is the publication id expression. Bind the search term twice, then
// the condition on rendition.social_account_id that says whose text may match.
func PostParts(id string) string {
	return id + " IN (" + postPartIDs() + ")"
}

// Posts matches publications by their main text or any part of them. id is the
// publication id expression. Bind the workspace, then the term three times, then
// the condition on rendition.social_account_id that says whose text may match.
func Posts(id string) string {
	return id + " IN (SELECT id FROM publications WHERE workspace_id = ? AND " + Matches(PostText) + " UNION ALL " + postPartIDs() + ")"
}

func postPartIDs() string {
	return `SELECT publication_id FROM publication_segments WHERE ` + Matches(SegmentText) + `
		UNION ALL
		SELECT rendition.publication_id FROM renditions AS rendition WHERE rendition.id IN (
			SELECT rendition_id FROM rendition_segments WHERE ` + OwnVersion + ` AND ` + Matches(VersionText) + `) AND ?`
}

// Library matches files by their description, name or tag, and by letters in
// the middle of a name or tag: people look for 0423 in IMG_20230423. id is the
// media id expression.
func Library(id, workspaceID, term string) (string, []any) {
	files, tags := Matches(MediaText), Matches("tag.name")
	fileArgs, tagArgs := []any{workspaceID, term}, []any{workspaceID, term}
	if utf8.RuneCountInString(term) >= 3 {
		pattern := ContainsPattern(term)
		files = "(" + files + " OR " + Contains("original_filename") + ")"
		tags = "(" + tags + " OR " + Contains("tag.name") + ")"
		fileArgs, tagArgs = append(fileArgs, pattern), append(tagArgs, pattern)
	}
	return id + ` IN (
		SELECT id FROM media_attachments WHERE workspace_id = ? AND ` + files + `
		UNION ALL
		SELECT assignment.media_id FROM media_tags AS tag JOIN media_tag_assignments AS assignment ON assignment.tag_id = tag.id
		WHERE tag.workspace_id = ? AND ` + tags + `)`, append(fileArgs, tagArgs...)
}

// Person matches prose, or part of a name or handle in the given columns. Parts
// shorter than three letters are left to the prose index: a trigram index
// cannot find them without reading every row.
func Person(document, term string, columns ...string) (string, []any) {
	predicate, args := Matches(document), []any{term}
	if utf8.RuneCountInString(term) >= 3 {
		for _, column := range columns {
			predicate += " OR " + Contains(column)
			args = append(args, ContainsPattern(term))
		}
	}
	return "(" + predicate + ")", args
}

// Matches is a full-text predicate for prose: accent- and case-insensitive,
// web-search syntax ("phrase", -exclude, or), every word a prefix. document
// is the indexed column expression. Bind the raw search term once.
func Matches(document string) string {
	return "openpost_search_document(" + document + ") @@ openpost_search_query(?)"
}

// Contains is a trigram substring predicate for identifiers such as emails,
// names, handles and filenames: accent- and case-insensitive. column is the
// indexed column. Bind ContainsPattern(term) once.
func Contains(column string) string {
	return "openpost_unaccent(" + column + ") ILIKE openpost_unaccent(?)"
}

// ContainsPattern turns a search term into the ILIKE pattern for Contains,
// escaping the LIKE wildcards so they match literally.
func ContainsPattern(term string) string {
	return "%" + likeEscaper.Replace(term) + "%"
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
