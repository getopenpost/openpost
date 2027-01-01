package handlers

import (
	"encoding/json"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestOnlyALivePostNamesItsRefusedParts(t *testing.T) {
	for status, want := range map[string]string{
		models.RenditionStatusPublished:  `["reply_limit","thumbnail"]`,
		models.RenditionStatusPublishing: "",
	} {
		body, err := json.Marshal(renditionResponse(models.Rendition{Status: status, RefusedParts: []string{"reply_limit", "thumbnail"}}, nil))
		require.NoError(t, err)
		var sent map[string]json.RawMessage
		require.NoError(t, json.Unmarshal(body, &sent))
		require.Equal(t, want, string(sent["refused_parts"]), status)
	}
}
