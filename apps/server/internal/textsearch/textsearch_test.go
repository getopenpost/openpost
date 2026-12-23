package textsearch_test

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/database"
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

// The words of every language OpenPost ships in. The bundled server runs in the
// C locale, where the database itself knows only ASCII letters, so both have to
// agree. The Go side has to agree too, because it quotes what PostgreSQL found.
func TestMatchesEveryShippedLanguageInEveryLocale(t *testing.T) {
	cases := []struct {
		document, search string
		want             bool
	}{
		{"価格を上げる理由。新しい値段", "価格", true},
		{"価格を上げる理由。新しい値段", "上げる", true}, // not at the start of the run
		{"価格を上げる理由。新しい値段", "値段", true},
		{"価格を上げる理由", "由", true},
		{"価格を上げる理由", "格上", false}, // both characters, not next to each other
		{"コーヒーカップ", "カップ", true},
		{"ｺｰﾋｰ", "コーヒー", true},
		{"我们提高了价格，因为成本上升", "价格", true},
		{"我们提高了价格，因为成本上升", "成本下降", false},
		{"구독가격을 올렸습니다", "가격", true},
		{"구독가격을 올렸습니다", "구독가격 올렸", true},
		{"가격", "격가", false},
		{"iPhone価格表", "iphone 価格", true},
		{"Цена ВЫРОСЛА, ёлка", "выросла", true},
		{"Цена ВЫРОСЛА, ёлка", "ЦЕНА елк", true},
		{"İstanbul ışık", "istanbul IŞIK", true},
		{"ŁÓDŹ, żółw", "lodz zolw", true},
		{"Größe und Straße", "grosse strasse", true},
		{"أسعار التسعير الجديد، والمنتج", "تسعير", true},
		{"أسعار التسعير الجديد، والمنتج", "اسعار المنتج", true},
		{"تسعير جديد", "التسعير", true},
		{"التسعير", "عير", false},
		{"“Launch” day—soon", "launch soon", true}, // typographic punctuation
		{"cafe\u0301 noir", "café", true},          // decomposed, as macOS names files
		{"Précios, ação e coração", "acao", true},
		{"pricing", "ricing", false},
		{"Price of glaze", "price rise", false}, // every word must be there
	}
	for name, db := range map[string]*bun.DB{"default locale": testdb.New(t), "C locale": newCLocaleDatabase(t)} {
		for _, test := range cases {
			var matched bool
			require.NoError(t, db.NewRaw("SELECT "+textsearch.Matches("?::text"), test.document, test.search).Scan(t.Context(), &matched))
			require.Equal(t, test.want, matched, "%s: %q in %q", name, test.search, test.document)
		}
	}
	for _, test := range cases {
		require.Equal(t, test.want, textsearch.Parse(test.search).Find(test.document).Score > 0, "Go: %q in %q", test.search, test.document)
	}
}

func newCLocaleDatabase(t *testing.T) *bun.DB {
	t.Helper()
	admin := testdb.Open(t, testdb.AdminURL(t))
	name := fmt.Sprintf("openpost_c_locale_%d", os.Getpid())
	_, err := admin.ExecContext(t.Context(), "CREATE DATABASE "+name+" TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C'")
	require.NoError(t, err)
	t.Cleanup(func() {
		_, err := admin.ExecContext(context.Background(), "DROP DATABASE "+name+" WITH (FORCE)")
		require.NoError(t, err)
	})
	address, err := url.Parse(testdb.AdminURL(t))
	require.NoError(t, err)
	address.Path = "/" + name
	db := testdb.Open(t, address.String())
	require.NoError(t, database.Migrate(t.Context(), db))
	return db
}

func TestExcerptQuotesTheWordsAroundTheMatch(t *testing.T) {
	quote := func(search, text string) string {
		var out strings.Builder
		for _, span := range textsearch.Parse(search).Find(text).Excerpt() {
			if span.Match {
				out.WriteString("[" + span.Text + "]")
			} else {
				out.WriteString(span.Text)
			}
		}
		return out.String()
	}
	require.Equal(t, "Nova [coleção] de inverno", quote("colecao", "Nova coleção de inverno"))
	require.Equal(t, "One line, [then] another", quote("then", "One line,\n\n  then another"))
	require.Equal(t, "来月から[価格]を変えます", quote("価格", "来月から価格を変えます"))
	require.Equal(t, "Nothing here", quote("missing", "Nothing here"))

	long := strings.Repeat("filler words go here ", 40) + "our pricing changes in May " + strings.Repeat("and more after that ", 40)
	quoted := quote("pricing", long)
	require.Regexp(t, `^….*our \[pricing\] changes in May.*…$`, quoted)
	require.Less(t, len(quoted), 200)
	// The end of a word that only starts with the search does not decide the quote.
	require.Contains(t, quote("price", "prices "+strings.Repeat("go up again ", 40)+"the price is right"), "the [price] is right")
}

func TestShortenedLeavesOutEndings(t *testing.T) {
	require.Equal(t, "pric", textsearch.Parse("Pricing").Shortened())
	require.Equal(t, "cela", textsearch.Parse("celadn").Shortened())
	require.Empty(t, textsearch.Parse("clay").Shortened())
	require.Empty(t, textsearch.Parse("価格を上げる").Shortened())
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
