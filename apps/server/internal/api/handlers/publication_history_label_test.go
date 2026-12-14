package handlers

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/openpost/backend/internal/models"
)

func TestHistoryDestinationLabelPrefersAccountNamesOverSlug(t *testing.T) {
	rendition := models.Rendition{Platform: "bluesky"}
	cases := []struct {
		name    string
		account models.SocialAccount
		want    string
	}{
		{"alias", models.SocialAccount{Alias: "Acme Studio", AccountUsername: "acme.bsky.social", Slug: "acme-7f3a"}, "Acme Studio"},
		{"username", models.SocialAccount{AccountUsername: "acme.bsky.social", Slug: "acme-7f3a"}, "@acme.bsky.social"},
		{"slug", models.SocialAccount{Slug: "acme-7f3a"}, "acme-7f3a"},
		{"platform", models.SocialAccount{}, "bluesky"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.want, historyDestinationLabel(tc.account, rendition))
		})
	}
}
