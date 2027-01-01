//go:build race

package imageprepare

import "time"

// Under -race, Go's race detector adds ~4x shadow memory and ~5x CPU overhead
// on 64-megapixel decodes.
const (
	workerRLimitDataBytes uint64 = 10 << 30
	workerRLimitCPU       uint64 = 240
	defaultDecodeTimeout         = 120 * time.Second
)
