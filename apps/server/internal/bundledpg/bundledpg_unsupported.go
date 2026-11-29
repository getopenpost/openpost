//go:build !unix

package bundledpg

import (
	"context"
	"errors"
	"path/filepath"
)

// Available is false: the bundled PostgreSQL needs a Unix system.
func Available() bool { return false }

// DataDir is where the bundled server would keep its files.
func DataDir(mediaPath string) string {
	return filepath.Join(filepath.Dir(mediaPath), "postgres")
}

// Server is not available on this platform.
type Server struct{}

// Start always fails on this platform.
func Start(context.Context, string, func(string, ...any)) (*Server, error) {
	return nil, errors.New("OPENPOST_DATABASE_URL is required on this platform")
}

// URL is empty on this platform.
func (*Server) URL() string { return "" }

// Stop does nothing on this platform.
func (*Server) Stop() {}
