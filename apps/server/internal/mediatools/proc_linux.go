//go:build linux

package mediatools

import (
	"errors"
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

const memoryLimitSupported = true

func childProcessAttributes() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGKILL}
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

func applyMemoryLimit(pid int, limitBytes uint64) error {
	if pid <= 0 || limitBytes == 0 {
		return nil
	}
	var cur unix.Rlimit
	if err := unix.Prlimit(pid, unix.RLIMIT_AS, nil, &cur); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			return nil
		}
		return err
	}
	target := limitBytes
	if cur.Max != unix.RLIM_INFINITY && target > cur.Max {
		target = cur.Max
	}
	if cur.Cur != unix.RLIM_INFINITY && cur.Cur <= target && cur.Max != unix.RLIM_INFINITY && cur.Max <= target {
		return nil
	}
	if err := unix.Prlimit(pid, unix.RLIMIT_AS, &unix.Rlimit{Cur: target, Max: target}, nil); !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
