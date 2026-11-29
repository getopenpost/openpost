// Package textsearch builds the search predicates that match the indexes in
// schema 0031_search.sql. A predicate only uses its index when the column
// expression is the one the index was built on, so callers pass exactly the
// indexed column expression.
package textsearch

import "strings"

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
