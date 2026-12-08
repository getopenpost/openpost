package providerlimits

import (
	"testing"

	"github.com/stretchr/testify/require"
)

func TestLinkedInPollDurations(t *testing.T) {
	require.Equal(t, []string{"ONE_DAY", "THREE_DAYS", "SEVEN_DAYS", "FOURTEEN_DAYS", "ONE_WEEK", "TWO_WEEKS"}, LinkedInPollDurationOptions())
	require.Equal(t, "ONE_DAY", NormalizeLinkedInPollDuration(" "))
	require.Equal(t, "SEVEN_DAYS", NormalizeLinkedInPollDuration("ONE_WEEK"))
	require.Equal(t, "FOURTEEN_DAYS", NormalizeLinkedInPollDuration("TWO_WEEKS"))
	require.Equal(t, "THREE_DAYS", LinkedInPollDurationForSeconds(72*3600))
	require.Equal(t, "FOURTEEN_DAYS", LinkedInPollDurationForSeconds(14*86400))
	require.Empty(t, LinkedInPollDurationForSeconds(48*3600))
}
