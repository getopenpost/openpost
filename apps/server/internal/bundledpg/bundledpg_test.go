//go:build unix

package bundledpg

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/openpost/backend/internal/database"
)

// An instance backup restore drops the populated schema and recreates every
// schema version in one transaction. That holds a lock on every table and
// index at once, which must fit the bundled server's lock table.
func TestRestoreShapedTransactionFitsTheLockTable(t *testing.T) {
	t.Parallel()
	if !Available() {
		t.Skip("PostgreSQL server programs are not on PATH")
	}
	ctx := context.Background()
	server, err := Start(ctx, filepath.Join(t.TempDir(), "postgres"), t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Stop()
	db, err := database.Open(server.URL(), "migrate")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if err := database.Migrate(ctx, db); err != nil {
		t.Fatal(err)
	}
	versions, err := database.SchemaVersions()
	if err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.Connect(ctx, server.URL())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	tx, err := conn.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "DROP SCHEMA public CASCADE; CREATE SCHEMA public"); err != nil {
		t.Fatal(err)
	}
	if err := database.ApplySchemaTx(ctx, tx, versions); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestStartInitializesRestartsAndRefusesSecondOwner(t *testing.T) {
	t.Parallel()
	if !Available() {
		t.Skip("PostgreSQL server programs are not on PATH")
	}
	ctx := context.Background()
	dataDir := filepath.Join(t.TempDir(), "postgres")

	server, err := Start(ctx, dataDir, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Start(ctx, dataDir, t.Logf); err == nil {
		t.Fatal("a second Start on the same directory succeeded")
	}
	// /data can be a Docker Desktop, SMB or NFS share that cannot hold Unix
	// sockets, so the server never listens inside its data directory.
	if sockets, _ := filepath.Glob(filepath.Join(dataDir, ".s.PGSQL.*")); len(sockets) > 0 {
		t.Fatalf("the data directory holds sockets: %v", sockets)
	}
	// Another data directory runs its own server beside this one.
	other, err := Start(ctx, filepath.Join(t.TempDir(), "postgres"), t.Logf)
	if err != nil {
		t.Fatalf("a second data directory could not start: %v", err)
	}
	query(t, other.URL(), "SELECT 1")
	other.Stop()
	query(t, server.URL(), "CREATE TABLE kept (value text); INSERT INTO kept VALUES ('survives restart'); CREATE EXTENSION citext; CREATE EXTENSION pg_trgm; CREATE EXTENSION unaccent")
	server.Stop()
	if _, err := os.Stat(filepath.Join(dataDir, "data", "postmaster.pid")); !os.IsNotExist(err) {
		t.Fatalf("postmaster.pid after stop: %v", err)
	}

	restarted, err := Start(ctx, dataDir, t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	defer restarted.Stop()
	conn, err := pgx.Connect(ctx, restarted.URL())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var value, encoding, listen string
	if err := conn.QueryRow(ctx, "SELECT value, pg_encoding_to_char(encoding), current_setting('listen_addresses') FROM kept, pg_database WHERE datname = current_database()").Scan(&value, &encoding, &listen); err != nil {
		t.Fatal(err)
	}
	if value != "survives restart" || encoding != "UTF8" || listen != "" {
		t.Fatalf("value=%q encoding=%q listen_addresses=%q", value, encoding, listen)
	}
}

func query(t *testing.T, url, sql string) {
	t.Helper()
	conn, err := pgx.Connect(context.Background(), url)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	if _, err := conn.Exec(context.Background(), sql); err != nil {
		t.Fatal(err)
	}
}
