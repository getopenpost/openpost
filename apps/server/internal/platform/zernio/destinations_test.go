package zernio

import (
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestPinterestBoardOptionsFollowPages(t *testing.T) {
	client := mock(t,
		exchange{request: "GET /v2/accounts/dest/destinations?limit=100", status: 200, body: `{"data":[
			{"id":"1127166681679387881","name":"Quick Saves","isDefault":true,"kind":"board","privacy":"PUBLIC"},
			{"id":"1127166681679522464","name":"","kind":"board","privacy":"SECRET"}
		],"pagination":{"nextCursor":"page/2","hasMore":true}}`},
		exchange{request: "GET /v2/accounts/dest/destinations?cursor=page%2F2&limit=100", status: 200, body: `{"data":[
			{"id":"1127166681679522999","name":"Recipes","kind":"board"}
		],"pagination":{"nextCursor":null,"hasMore":false}}`},
	)
	provider, ok := client.Publisher("secret", "pinterest", "dest", nil).(platform.DestinationOptionsProvider)
	require.True(t, ok, "Zernio Pinterest accounts must list their boards")
	options, err := provider.ListDestinationOptions(t.Context(), "", platform.DestinationOptionsInput{})
	require.NoError(t, err)
	require.Equal(t, map[string][]platform.DestinationOption{"pinterest_boards": {
		{Value: "1127166681679387881", Label: "Quick Saves"},
		{Value: "1127166681679522464", Label: "1127166681679522464"},
		{Value: "1127166681679522999", Label: "Recipes"},
	}}, options)
}

func TestPinterestBoardOptionsRejectForeignRows(t *testing.T) {
	for name, body := range map[string]string{
		"not a board":    `{"data":[{"id":"1127166681679387881","name":"Page","kind":"page"}],"pagination":{"hasMore":false}}`,
		"non-numeric id": `{"data":[{"id":"../boards","name":"Quick Saves","kind":"board"}],"pagination":{"hasMore":false}}`,
		"no pagination":  `{"data":[]}`,
	} {
		t.Run(name, func(t *testing.T) {
			client := mock(t, exchange{request: "GET /v2/accounts/dest/destinations?limit=100", status: 200, body: body})
			provider := client.Publisher("secret", "pinterest", "dest", nil).(platform.DestinationOptionsProvider)
			_, err := provider.ListDestinationOptions(t.Context(), "", platform.DestinationOptionsInput{})
			require.ErrorIs(t, err, errResponse)
		})
	}
}

func TestOnlyPinterestListsZernioDestinations(t *testing.T) {
	provider := mock(t).Publisher("secret", "linkedin", "dest", nil).(platform.DestinationOptionsProvider)
	options, err := provider.ListDestinationOptions(t.Context(), "", platform.DestinationOptionsInput{})
	require.NoError(t, err)
	require.Empty(t, options)
}
