package settingx

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDecodePersistedSettings(t *testing.T) {
	for _, raw := range []string{"", " ", "null"} {
		settings, err := DecodePersisted[any](raw, "test settings")
		require.NoError(t, err)
		require.Nil(t, settings)
	}

	settings, err := DecodePersisted[any]("{}", "test settings")
	require.NoError(t, err)
	require.NotNil(t, settings)
	require.Empty(t, settings)

	state, err := DecodePersisted[string](`{"connection_type":"bot","invalid":17}`, "account capability state")
	require.ErrorContains(t, err, "account capability state")
	require.Nil(t, state)

	settings, err = DecodePersisted[any]("[]", "test settings")
	require.ErrorContains(t, err, "test settings")
	require.Nil(t, settings)

	stringsOnly := ReadPersistedStrings(`{"connection_type":"instagram_login","verified":true,"scopes":["publish"]}`, "account capability state")
	require.Equal(t, map[string]string{"connection_type": "instagram_login"}, stringsOnly)
}
