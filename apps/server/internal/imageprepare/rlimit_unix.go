//go:build linux || darwin

package imageprepare

import (
	"os"
	"runtime"
	"syscall"
)

const workerRLimitNoFile uint64 = 64

func applyWorkerRLimits() {
	setLowerRLimit(syscall.RLIMIT_CPU, workerRLimitCPU)
	setLowerRLimit(syscall.RLIMIT_FSIZE, 0)
	setLowerRLimit(syscall.RLIMIT_CORE, 0)
	setLowerRLimit(syscall.RLIMIT_NOFILE, workerRLimitNoFile)
	if runtime.GOOS == "linux" {
		setLowerRLimit(syscall.RLIMIT_DATA, workerRLimitDataBytes)
		// Raise oom_score_adj so the kernel prefers terminating a worker child
		// before the web server or PostgreSQL. Ignore errors when restricted.
		_ = os.WriteFile("/proc/self/oom_score_adj", []byte("500"), 0)
	}
}

func setLowerRLimit(resource int, limit uint64) {
	var cur syscall.Rlimit
	if err := syscall.Getrlimit(resource, &cur); err != nil {
		return
	}
	if limit > cur.Max {
		limit = cur.Max
	}
	_ = syscall.Setrlimit(resource, &syscall.Rlimit{Cur: limit, Max: limit})
}

func workerExecutable() (string, error) {
	if runtime.GOOS == "linux" {
		return "/proc/self/exe", nil
	}
	return os.Executable()
}
