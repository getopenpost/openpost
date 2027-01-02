//go:build linux

package mediatools

import (
	"errors"
	"os"
	"strconv"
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
	if err := unix.Prlimit(pid, unix.RLIMIT_AS, nil, &cur); err == nil && cur.Max < limitBytes {
		limitBytes = cur.Max
	}
	// When the server itself runs out of memory, this child goes first.
	_ = os.WriteFile("/proc/"+strconv.Itoa(pid)+"/oom_score_adj", []byte("500"), 0)
	if err := unix.Prlimit(pid, unix.RLIMIT_AS, &unix.Rlimit{Cur: limitBytes, Max: limitBytes}, nil); !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}
