package jobregistry_test

import (
	"testing"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/stretchr/testify/require"
)

// The process starts workers from Lanes. A kind whose lane is missing there
// would stay pending forever.
func TestEveryJobKindHasAWorker(t *testing.T) {
	workers := map[jobregistry.Lane]int{}
	for _, lane := range jobregistry.Lanes() {
		require.NotContains(t, workers, lane.Lane, "a lane is started once")
		workers[lane.Lane] = lane.Workers
	}
	definitions := jobregistry.Definitions()
	require.NotEmpty(t, definitions)
	for _, definition := range definitions {
		require.Positive(t, workers[definition.Lane], "%s has no worker", definition.Type)
	}
	require.Equal(t, 1, workers[jobregistry.LaneGeneral], "startup scheduling and retention have one owner")
}
