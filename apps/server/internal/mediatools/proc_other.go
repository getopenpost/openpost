//go:build !unix

package mediatools

import (
	"os"
	"syscall"
)

const memoryLimitSupported = false

func childProcessAttributes() *syscall.SysProcAttr { return nil }

func killProcessGroup(p *os.Process) error {
	if p == nil {
		return nil
	}
	return p.Kill()
}

func applyMemoryLimit(_ int, _ uint64) error { return nil }
