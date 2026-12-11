package queue

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/stretchr/testify/require"
)

func TestWorkerValidatesConfiguredLaneBeforeClaiming(t *testing.T) {
	worker := NewWorker(nil, "publish-test", time.Hour, Services{})
	worker.SetLane(jobregistry.LanePublish)
	require.ErrorContains(t, worker.ValidateExecutors(), jobregistry.TypePublishPublication)
	// Startup must stop before subscribing or querying (no DB is configured).
	worker.Start(t.Context())
	require.NoError(t, worker.Wait(t.Context()))

	worker = NewWorker(nil, "publish-test", time.Hour, Services{Publisher: &publisher.Service{}})
	worker.SetLane(jobregistry.LanePublish)
	require.NoError(t, worker.ValidateExecutors())

	worker.SetLane(jobregistry.LaneInboxCollection)
	require.ErrorContains(t, worker.ValidateExecutors(), "missing executors")
}
