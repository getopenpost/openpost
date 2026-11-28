package editoragent

import "sync"

// notifier wakes in-process waiters when relay state changes. It is a latency
// optimisation only: every waiter also re-checks the database on a fallback
// interval, so other server instances and missed signals still converge.
//
// A key's entry exists only while at least one waiter is subscribed, so signals
// for keys nobody waits on are free and nothing accumulates.
type notifier struct {
	mu      sync.Mutex
	entries map[string]*notifyEntry
}

type notifyEntry struct {
	ch   chan struct{}
	refs int
}

var (
	sessionSignals = &notifier{entries: map[string]*notifyEntry{}}
	requestSignals = &notifier{entries: map[string]*notifyEntry{}}
)

// subscribe returns a channel closed by the next signal for key and a release
// func. Subscribe before reading the database so a signal between the read and
// the wait is not lost.
func (n *notifier) subscribe(key string) (<-chan struct{}, func()) {
	n.mu.Lock()
	entry := n.entries[key]
	if entry == nil {
		entry = &notifyEntry{ch: make(chan struct{})}
		n.entries[key] = entry
	}
	entry.refs++
	ch := entry.ch
	n.mu.Unlock()
	var once sync.Once
	return ch, func() {
		once.Do(func() {
			n.mu.Lock()
			entry.refs--
			if entry.refs == 0 && n.entries[key] == entry {
				delete(n.entries, key)
			}
			n.mu.Unlock()
		})
	}
}

// signal wakes every current waiter of key.
func (n *notifier) signal(key string) {
	n.mu.Lock()
	if entry := n.entries[key]; entry != nil {
		close(entry.ch)
		entry.ch = make(chan struct{})
	}
	n.mu.Unlock()
}
