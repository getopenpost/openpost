package memlimit

import (
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/require"
)

func TestTheSmallestLimitAroundTheProcessCounts(t *testing.T) {
	file := func(content string) *fstest.MapFile { return &fstest.MapFile{Data: []byte(content)} }
	const machine = "MemTotal:        8131400 kB\nMemFree:          200000 kB\n"
	const machineBytes = 8131400 << 10

	for name, test := range map[string]struct {
		system fstest.MapFS
		want   int64
	}{
		"container that sees only its own group": {fstest.MapFS{
			"proc/meminfo":             file(machine),
			"proc/self/cgroup":         file("0::/\n"),
			"sys/fs/cgroup/memory.max": file("1610612736\n"),
		}, 1536 << 20},
		"service under a smaller slice": {fstest.MapFS{
			"proc/meminfo":     file(machine),
			"proc/self/cgroup": file("0::/apps.slice/openpost.service\n"),
			"sys/fs/cgroup/apps.slice/openpost.service/memory.max": file("max\n"),
			"sys/fs/cgroup/apps.slice/memory.max":                  file("1073741824\n"),
		}, 1 << 30},
		"no limit leaves the machine's memory": {fstest.MapFS{
			"proc/meminfo":             file(machine),
			"proc/self/cgroup":         file("0::/\n"),
			"sys/fs/cgroup/memory.max": file("max\n"),
		}, machineBytes},
		"version 1, where the path names the host's group": {fstest.MapFS{
			"proc/meminfo":     file(machine),
			"proc/self/cgroup": file("5:cpu,cpuacct:/docker/abc\n4:memory:/docker/abc\n"),
			"sys/fs/cgroup/memory/memory.limit_in_bytes": file("536870912\n"),
		}, 512 << 20},
		"version 1 without a limit": {fstest.MapFS{
			"proc/meminfo":     file(machine),
			"proc/self/cgroup": file("4:memory:/\n"),
			"sys/fs/cgroup/memory/memory.limit_in_bytes": file("9223372036854771712\n"),
		}, machineBytes},
		"a system that says nothing": {fstest.MapFS{}, 0},
	} {
		t.Run(name, func(t *testing.T) {
			require.Equal(t, test.want, read(test.system))
		})
	}
}
