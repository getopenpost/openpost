//go:build !race

package imageprepare

import "time"

const (
	// workerRLimitDataBytes caps per-worker heap and writable anonymous mappings
	// on Linux. The kernel counts reserved memory, which is more than what is in
	// use: the largest admitted picture, a 64-megapixel AVIF, reserves 2.4 GiB
	// and uses 1.7 GiB. Progressive JPEGs and 16-bit PNGs stay near 1.1 GiB.
	workerRLimitDataBytes uint64 = 3 << 30
	// workerRLimitCPU bounds total CPU seconds across worker threads alongside
	// the wall-clock decode timeout.
	workerRLimitCPU      uint64 = 60
	defaultDecodeTimeout        = 30 * time.Second
)
