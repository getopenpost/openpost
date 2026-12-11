package providerlimits

// OpenPost bounds direct uploads independently of the remote storage limit.
// A smaller per-network limit still applies.
const (
	ZernioImageMaxBytes = 8 << 20
	ZernioVideoMaxBytes = 100 << 20
)
