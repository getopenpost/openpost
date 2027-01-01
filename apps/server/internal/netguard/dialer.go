package netguard

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"syscall"
	"testing"
	"time"
)

// ErrOtherMachine reports a test that tried to connect to another machine.
var ErrOtherMachine = errors.New("a test may connect only to the machine it runs on")

// SDKs fall back to the default transport, so a test binary gets one that stays
// on this machine before its first test runs.
func init() { //nolint:gochecknoinits // nothing else runs in every test binary
	if !testing.Testing() {
		return
	}
	transport := http.DefaultTransport.(*http.Transport)
	transport.Proxy = nil
	transport.DialContext = NewDialer(DefaultTimeout).DialContext
}

// NewDialer builds the dialer for connections to other servers. In a test
// binary it reaches only the machine it runs on, so no test can send something
// to a live service.
func NewDialer(timeout time.Duration) *net.Dialer {
	dialer := &net.Dialer{Timeout: timeout, KeepAlive: 30 * time.Second}
	if testing.Testing() {
		dialer.Control = stayOnThisMachine
	}
	return dialer
}

func stayOnThisMachine(network, address string, _ syscall.RawConn) error {
	if strings.HasPrefix(network, "unix") {
		return nil
	}
	if target, err := netip.ParseAddrPort(address); err == nil && target.Addr().Unmap().IsLoopback() {
		return nil
	}
	return fmt.Errorf("%w: %s", ErrOtherMachine, address)
}
