package zernio

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestFacebookCompoundIdentityUsesTheSelectedPage(t *testing.T) {
	f := Features{network: "facebook", user: "100:page:300"}
	yes, no := true, false
	require.True(t, f.ownsExternalPost(measurement{PlatformPostID: "300_918"}))
	require.True(t, f.ownsExternalPost(measurement{PlatformPostID: "300_918", IsOwner: &yes}))
	require.False(t, f.ownsExternalPost(measurement{PlatformPostID: "300_918", IsOwner: &no}))
	require.False(t, f.ownsExternalPost(measurement{PlatformPostID: "100_918", IsOwner: &yes}))
	f.user = "100:page:300:page:400"
	require.False(t, f.ownsExternalPost(measurement{PlatformPostID: "400_918", IsOwner: &yes}))
}
