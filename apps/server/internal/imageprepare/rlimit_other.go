//go:build !linux && !darwin

package imageprepare

import "os"

func applyWorkerRLimits() {}

func workerExecutable() (string, error) {
	return os.Executable()
}
