//go:build unix && !linux

package bundledpg

import "syscall"

// childProcessAttributes keeps terminal signals away from PostgreSQL, so
// OpenPost shuts it down in order.
func childProcessAttributes() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}
