package database

import (
	"context"
	"errors"
	"io"
	"log"
	"net"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/uptrace/bun"
)

var (
	ErrPostgresVersion = errors.New("PostgreSQL needs an upgrade")
	ErrReadOnly        = errors.New("PostgreSQL is read-only")
)

// OpenReady waits for PostgreSQL before any secret, import or migration work.
// Only this read is retried. A failed migration may have committed earlier files.
func OpenReady(ctx context.Context, dsn, role string) (*bun.DB, string, error) {
	cfg, err := parseConnConfig(dsn)
	if err != nil {
		return nil, "", err
	}
	// Never reconstruct a URL. User info, database, query parameters and socket
	// directories can all contain secrets or local paths.
	address := "local socket"
	if !strings.HasPrefix(cfg.Host, "/") {
		address = net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port)))
	}
	db := openConfigured(cfg, role)
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	for first := true; ; first = false {
		attempt, done := context.WithTimeout(ctx, 5*time.Second)
		err = checkServer(attempt, db)
		done()
		if err == nil {
			return db, address, nil
		}
		if !serverStarting(err) || ctx.Err() != nil {
			break
		}
		if first {
			log.Printf("Waiting for PostgreSQL at %q to accept connections. OpenPost will retry for up to one minute.", address)
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Second):
			continue
		}
		break
	}
	_ = db.Close()
	return nil, address, err
}

func checkServer(ctx context.Context, db *bun.DB) error {
	var version int
	var readOnly bool
	err := db.QueryRowContext(ctx, `SELECT current_setting('server_version_num')::integer,
		current_setting('transaction_read_only')::boolean`).Scan(&version, &readOnly)
	if err != nil {
		return err
	}
	// The v7 catch-up and JSON conversion need IS JSON and pg_input_is_valid.
	// Keep existing working 16 installations running.
	if version < 160000 {
		return ErrPostgresVersion
	}
	if readOnly {
		return ErrReadOnly
	}
	return nil
}

func serverStarting(err error) bool {
	switch ErrorCode(err) {
	case "57P03", "57P01", "57P02", "08001", "08006", "53300":
		return true
	case "":
		var network net.Error
		var dns *net.DNSError
		return errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) ||
			errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.EHOSTUNREACH) ||
			errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
			errors.As(err, &dns) || errors.As(err, &network) && network.Timeout()
	default:
		return false
	}
}
