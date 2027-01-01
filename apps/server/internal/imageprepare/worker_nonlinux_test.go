//go:build !linux

package imageprepare

func handleLinuxFaultyTestWorker(string) bool { return false }
