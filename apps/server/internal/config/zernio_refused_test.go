package config

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestOnlyTheServersOwnZernioKeysConcernTheOperator(t *testing.T) {
	told := 0
	key := ZernioKey{WorkspaceID: "ws-1", APIKey: "server-key", InstanceAPIKey: "shared-key", Refused: func() { told++ }}
	key.rejected("a-workspace-key")
	require.Zero(t, told)
	key.rejected("shared-key")
	key.rejected("server-key")
	require.Equal(t, 2, told)
	ZernioKey{InstanceAPIKey: "shared-key"}.rejected("shared-key")
}
