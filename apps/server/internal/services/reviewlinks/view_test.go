package reviewlinks

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/services/publications"
	"github.com/stretchr/testify/require"
)

func TestPublicSnapshotKeepsTeamDetailsPrivate(t *testing.T) {
	stored := `{"id":"post","workspace_id":"ws-secret","created_by":"user-secret","title":"Internal title","source_text":"Private source","metadata":{"brief":"secret-brief"},
		"renditions":[
			{"id":"x","platform":"x","body":"Shown words","title":"Internal title","error":"secret-error","media":[{"id":"m1","mime_type":"image/png","original_filename":"secret-name.png"}],"settings":{"cover_media_id":"cover","first_comment":"Shown comment","mentions":{"text":"@secret","spans":[]}}},
			{"id":"yt","platform":"youtube","body":"Shown description"}]}`
	post, err := PublicSnapshot(stored)
	require.NoError(t, err)
	public, err := json.Marshal(post)
	require.NoError(t, err)
	require.NotContains(t, string(public), "secret")
	require.NotContains(t, string(public), "Private source")
	require.Equal(t, "Shown words", post.Renditions[0].Body)
	require.Equal(t, map[string]any{"cover_media_id": "cover", "first_comment": "Shown comment"}, post.Renditions[0].Settings)
	require.Empty(t, post.Renditions[0].Title, "X prints no title")
	require.Equal(t, "Internal title", post.Renditions[1].Title, "YouTube prints it")
	require.ElementsMatch(t, []string{"m1", "cover"}, snapshotMediaIDs(post))
	require.IsType(t, publications.PublicationResponse{}, post)
}

func TestTypedNamesStayOnOneReadableLine(t *testing.T) {
	require.Equal(t, "Marta Silva", CleanName("  Marta\n\t\u202eSilva\x00 "))
	require.Empty(t, CleanName("\u202e\u2066\n"))
	for _, invisible := range []string{"\u200b\u200b", "\u3164", "\u115f\u1160", "\uffa0", "\u2060\ufeff", "--"} {
		require.Empty(t, CleanName(invisible), "%q", invisible)
	}
	require.Equal(t, "王 小明", CleanName("王 小\u200b明"))
	require.Len(t, []rune(CleanName(strings.Repeat("ã", 200))), MaxName)
}
