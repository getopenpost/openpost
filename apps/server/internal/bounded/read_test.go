package bounded

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestPrefixCeilings(t *testing.T) {
	source := strings.NewReader("abcdef")
	_, err := Prefix(source, 17<<20)
	require.Error(t, err)
	_, err = AssetPrefix(source, 51<<20)
	require.Error(t, err)
	prefix, err := Prefix(source, 3)
	require.NoError(t, err)
	require.Equal(t, "abc", string(prefix))
	require.Equal(t, 3, source.Len())
}
