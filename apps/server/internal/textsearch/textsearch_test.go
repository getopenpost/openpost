package textsearch_test

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/openpost/backend/internal/textsearch"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestMatchesFoldsAccentsAndCaseAndTreatsWordsAsPrefixes(t *testing.T) {
	db := testdb.New(t)
	matches := func(document, search string) bool {
		t.Helper()
		var matched bool
		require.NoError(t, db.NewRaw("SELECT "+textsearch.Matches("?::text"), document, search).Scan(t.Context(), &matched))
		return matched
	}

	document := "Crème Brûlée LAUNCH party: the summer-launch plan"
	for _, search := range []string{
		"creme", "CRÈME", "brulee", // accents and case fold both ways
		"launc", "Summer-lau", "bru", // every word is a prefix
		`"creme brulee"`, `"brûlée launch"`, // phrases keep word order
		"party plan", "plan party", // words match anywhere
		"party -dinner", "dinner or plan", // web-search exclusion and or
	} {
		require.True(t, matches(document, search), "%q should match", search)
	}
	for _, search := range []string{
		"aunch",           // not a word prefix
		`"brulee creme"`,  // phrase order matters
		"party -launch",   // exclusion removes the row
		"party dinner",    // every word must match
		"!!!", "   ", "-", // no searchable words matches nothing
	} {
		require.False(t, matches(document, search), "%q should not match", search)
	}
}

func TestContainsMatchesSubstringsWithoutAccentsCaseOrWildcards(t *testing.T) {
	db := testdb.New(t)
	contains := func(value, search string) bool {
		t.Helper()
		var matched bool
		require.NoError(t, db.NewRaw("SELECT "+textsearch.Contains("?::text"), value, textsearch.ContainsPattern(search)).Scan(t.Context(), &matched))
		return matched
	}

	require.True(t, contains("José.Muñoz@Example.com", "jose.munoz"))
	require.True(t, contains("José.Muñoz@Example.com", "OZ@EXA"))
	require.True(t, contains("IMG_1234.JPG", "g_12"))
	require.True(t, contains("100%_real", "0%_r"))
	require.False(t, contains("IMG-1234.JPG", "g_12"), "_ matches only an underscore")
	require.False(t, contains("100 percent", "0%"), "% matches only a percent sign")
	require.False(t, contains(`a\b`, `a\\b`), "a backslash matches only itself")
	require.True(t, contains(`a\b`, `a\b`))
}

// The plan assertions only check that the index can serve the predicate.
// Sequential scans are disabled so the result does not depend on table size
// or statistics.
func TestSearchPredicatesUseTheirIndexes(t *testing.T) {
	db := testdb.NewNoFK(t)
	ctx := t.Context()
	for index := range 500 {
		_, err := db.NewRaw(`INSERT INTO publications (id, workspace_id, created_by, title, source_text, source_content, created_at, updated_at)
			VALUES (?, 'workspace', 'user', ?, ?, '', now(), now())`,
			fmt.Sprintf("publication-%d", index), fmt.Sprintf("Draft %d", index), fmt.Sprintf("Body text %d", index)).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewRaw(`INSERT INTO users (id, email, username, display_name, created_at) VALUES (?, ?, ?, ?, now())`,
			fmt.Sprintf("user-%d", index), fmt.Sprintf("person%d@example.com", index), fmt.Sprintf("person%d", index), fmt.Sprintf("Person %d", index)).Exec(ctx)
		require.NoError(t, err)
	}
	_, err := db.ExecContext(ctx, "ANALYZE publications, users")
	require.NoError(t, err)

	requireIndex(t, db, "publications_search_idx",
		"SELECT id FROM publications AS publication WHERE "+textsearch.Matches("publication.title || ' ' || publication.source_text"), "launc")
	requireIndex(t, db, "users_email_trgm_idx",
		"SELECT id FROM users AS u WHERE "+textsearch.Contains("u.email"), textsearch.ContainsPattern("son12@exa"))
	requireIndex(t, db, "users_email_key", "SELECT id FROM users WHERE email = ?", "Person12@Example.COM")
	requireIndex(t, db, "users_username_key", "SELECT id FROM users WHERE username = ?", "PERSON12")
}

func requireIndex(t *testing.T, db *bun.DB, index, query string, args ...any) {
	t.Helper()
	tx, err := db.BeginTx(t.Context(), nil)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback() }()
	_, err = tx.ExecContext(t.Context(), "SET LOCAL enable_seqscan = off")
	require.NoError(t, err)
	var plan []string
	require.NoError(t, tx.NewRaw("EXPLAIN "+query, args...).Scan(context.WithoutCancel(t.Context()), &plan))
	require.Contains(t, strings.Join(plan, "\n"), index)
}
