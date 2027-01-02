// Package memlimit reports how much memory this process may use, so work that
// runs in its own processes can be sized for the server it is on.
package memlimit

import (
	"io/fs"
	"os"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Bytes returns the smallest limit that applies to this process: the one of its
// container or service, of any group around it, or the machine's own memory.
// It returns 0 where the system does not say.
func Bytes() int64 { return read(os.DirFS("/")) }

func read(system fs.FS) int64 {
	limits := []int64{machineMemory(system)}
	for line := range strings.Lines(readFile(system, "proc/self/cgroup")) {
		// Each line is "hierarchy:controllers:path". Version 2 has one
		// hierarchy, numbered 0, without controllers.
		parts := strings.SplitN(strings.TrimSpace(line), ":", 3)
		if len(parts) != 3 {
			continue
		}
		switch {
		case parts[0] == "0" && parts[1] == "":
			limits = append(limits, groupLimits(system, "sys/fs/cgroup", parts[2], "memory.max")...)
		case slices.Contains(strings.Split(parts[1], ","), "memory"):
			limits = append(limits, groupLimits(system, "sys/fs/cgroup/memory", parts[2], "memory.limit_in_bytes")...)
		}
	}
	var smallest int64
	for _, limit := range limits {
		if limit > 0 && (smallest == 0 || limit < smallest) {
			smallest = limit
		}
	}
	return smallest
}

// groupLimits reads the limit of a control group and of every group above it.
// A container may see only its own group, mounted at the root, under a path
// that names the host's; the walk ends at that root either way.
func groupLimits(system fs.FS, mount, group, file string) []int64 {
	var limits []int64
	for group = path.Clean("/" + group); ; group = path.Dir(group) {
		value := strings.TrimSpace(readFile(system, path.Join(mount, group, file)))
		// "max" means no limit here, and is skipped like a missing file.
		if limit, err := strconv.ParseInt(value, 10, 64); err == nil {
			limits = append(limits, limit)
		}
		if group == "/" {
			return limits
		}
	}
}

func machineMemory(system fs.FS) int64 {
	for line := range strings.Lines(readFile(system, "proc/meminfo")) {
		if fields := strings.Fields(line); len(fields) >= 2 && fields[0] == "MemTotal:" {
			kib, err := strconv.ParseInt(fields[1], 10, 64)
			if err != nil {
				return 0
			}
			return kib << 10
		}
	}
	return 0
}

func readFile(system fs.FS, name string) string {
	content, err := fs.ReadFile(system, name)
	if err != nil {
		return ""
	}
	return string(content)
}
