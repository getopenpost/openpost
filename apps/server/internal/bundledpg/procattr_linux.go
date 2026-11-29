package bundledpg

import "syscall"

// childProcessAttributes keeps terminal signals away from PostgreSQL, so
// OpenPost shuts it down in order, and has the kernel request a fast shutdown
// if OpenPost dies without stopping it.
func childProcessAttributes() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true, Pdeathsig: syscall.SIGINT}
}
