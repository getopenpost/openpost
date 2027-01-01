package weblink

import (
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

var unsafeAddresses = []string{
	"javascript:alert(1)",
	"JaVaScRiPt:alert(1)",
	"  javascript:alert(1)",
	"\x01javascript:alert(1)",
	"java\tscript:alert(1)",
	"java\nscript:alert(1)",
	"javascript://example.com/%0aalert(1)",
	"data:text/html,<script>alert(1)</script>",
	"vbscript:msgbox(1)",
	"file:///etc/passwd",
	"blob:https://example.com/id",
	"intent://example.com#Intent;end",
	"//example.com/path",
	"\\\\example.com\\path",
	"/relative",
	"https:example.com",
	"https://",
	"https://:443/",
	"https://user:secret@example.com/",
	"https://example.com\\@other.example/",
	"javascript%3Aalert(1)",
}

func TestUnsafeAddressesNeverBecomeLinksOrTargets(t *testing.T) {
	t.Parallel()
	for _, raw := range unsafeAddresses {
		_, err := ParseTarget(raw)
		require.ErrorIs(t, err, ErrUnsafe, "%q", raw)
		require.Empty(t, Clean(raw), "%q", raw)

		// A conversion that skips Clean is still blanked on the way out.
		encoded, err := json.Marshal(Link(raw))
		require.NoError(t, err)
		require.JSONEq(t, `""`, string(encoded), "%q", raw)

		quoted, err := json.Marshal(raw)
		require.NoError(t, err)
		var target Target
		require.Error(t, json.Unmarshal(quoted, &target), "%q", raw)
		var link Link
		require.NoError(t, json.Unmarshal(quoted, &link))
		require.Empty(t, link, "%q", raw)
	}
}

func TestWebAddressesKeepTheirExactText(t *testing.T) {
	t.Parallel()
	for _, raw := range []string{
		"https://example.com",
		"http://localhost:8080/path?a=1&b=2#part",
		"HTTPS://Example.com/Path",
		"https://[::1]:8443/",
		"https://example.com/%E2%9C%93?next=javascript:alert(1)",
	} {
		target, err := ParseTarget(" " + raw + "\n")
		require.NoError(t, err, "%q", raw)
		require.Equal(t, raw, target.String())
		require.Equal(t, Link(raw), Clean(raw))

		encoded, err := json.Marshal(target)
		require.NoError(t, err)
		var decoded string
		require.NoError(t, json.Unmarshal(encoded, &decoded))
		require.Equal(t, raw, decoded)
	}
}

func TestLinksAreCheckedBothWaysInTheDatabase(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	_, err := db.ExecContext(ctx, "CREATE TABLE weblink_rows (id text PRIMARY KEY, address text)")
	require.NoError(t, err)

	for id, link := range map[string]Link{
		"unsafe": Link("javascript:" + "alert(1)"),
		"safe":   "https://example.com/post",
	} {
		_, err := db.ExecContext(ctx, "INSERT INTO weblink_rows (id, address) VALUES (?, ?)", id, link)
		require.NoError(t, err)
	}
	stored := func(id string) (address string) {
		require.NoError(t, db.NewRaw("SELECT address FROM weblink_rows WHERE id = ?", id).Scan(ctx, &address))
		return address
	}
	require.Empty(t, stored("unsafe"))
	require.Equal(t, "https://example.com/post", stored("safe"))

	_, err = db.ExecContext(ctx, "INSERT INTO weblink_rows (id, address) VALUES ('old', 'javascript:alert(1)'), ('none', NULL)")
	require.NoError(t, err)
	type row struct {
		ID      string
		Address Link
	}
	var rows []row
	require.NoError(t, db.NewRaw("SELECT id, address FROM weblink_rows ORDER BY id").Scan(ctx, &rows))
	require.Equal(t, []row{{"none", ""}, {"old", ""}, {"safe", "https://example.com/post"}, {"unsafe", ""}}, rows)
}
