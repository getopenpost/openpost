//go:build unix && !linux

package mediatools

import (
	"errors"
	"os"
	"syscall"
)

const memoryLimitSupported = false

func childProcessAttributes() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}

func killProcessGroup(p *os.Process) error {
	if p == nil {
		return nil
	}
	if err := syscall.Kill(-p.Pid, syscall.SIGKILL); !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}

// applyMemoryLimit is a no-op on non-Linux Unix systems (such as macOS), where
// RLIMIT_AS includes the large dyld shared cache.
func applyMemoryLimit(_ int, _ uint64) error { return nil }
