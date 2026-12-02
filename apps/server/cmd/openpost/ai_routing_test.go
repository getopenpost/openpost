package main

import (
	"testing"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/stretchr/testify/require"
)

func TestPublicationBuilderDeadlineFitsItsSequentialRequests(t *testing.T) {
	// Director, writer, and one rewrite after the creative critique.
	require.GreaterOrEqual(t, publicationBuilderTimeout, 3*contentAIRequestTimeout)
	require.Less(t, publicationBuilderTimeout, jobregistry.Timeout(jobregistry.TypePublicationBuild))
}
