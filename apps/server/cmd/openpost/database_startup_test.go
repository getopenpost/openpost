package main

import (
	"context"
	"io"
	"net"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgproto3"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Exercise the actual process, including its final log line and synchronous
// report. Only the local receiver and the isolated database reach the child.
func TestDatabaseStartupProcess(t *testing.T) {
	if os.Getenv("OPENPOST_TEST_MIGRATE") == "1" {
		os.Args = []string{"openpost", "migrate"}
		ctx := t.Context()
		if os.Getenv("OPENPOST_TEST_SHORT_DEADLINE") == "1" {
			var cancel context.CancelFunc
			ctx, cancel = context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
		}
		runOpenPost(ctx)
	}
}

func migrationProcess(t *testing.T) (*diagnosticsHTTPHarness, func(string, bool) string) {
	t.Helper()
	receiver, _ := newDiagnosticsHTTPHarness(t)
	dir := t.TempDir()
	return receiver, func(dsn string, success bool) string {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 80*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestDatabaseStartupProcess$")
		cmd.Dir = dir
		cmd.Env = []string{
			"OPENPOST_TEST_MIGRATE=1", "OPENPOST_DATABASE_URL=" + dsn,
			"OPENPOST_APP_URL=http://localhost:8080",
			"OPENPOST_DIAGNOSTICS_ENABLED=true",
			"OPENPOST_DIAGNOSTICS_RECEIVER_URL=" + receiver.server.URL,
			"OPENPOST_DIAGNOSTICS_STATE_FILE=" + filepath.Join(dir, "identity"),
		}
		if !success {
			cmd.Env = append(cmd.Env, "OPENPOST_TEST_SHORT_DEADLINE=1")
		}
		out, err := cmd.CombinedOutput()
		if success {
			require.NoError(t, err, "%s", out)
			require.Contains(t, string(out), `"status":"migrated"`)
		} else {
			require.Error(t, err)
			require.NoError(t, ctx.Err())
			require.Contains(t, string(out), "OpenPost does not start")
		}
		return string(out)
	}
}

// The shared test server can trust local clients. Speak PostgreSQL up to its
// startup response so password failures and recovery work under either policy.
func startupEndpoint(t *testing.T, target string, code string, delay time.Duration) string {
	t.Helper()
	u, err := url.Parse(target)
	require.NoError(t, err)
	upstream := u.Host
	listener, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	t.Cleanup(func() { _ = listener.Close() })
	u.Host = listener.Addr().String()
	q := u.Query()
	q.Set("sslmode", "disable")
	q.Del("host")
	u.RawQuery = q.Encode()
	if code == "28P01" {
		u.User = url.UserPassword("private-user", "private-secret")
	}
	ready := time.Now().Add(delay)
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				if code == "28P01" || time.Now().Before(ready) {
					backend := pgproto3.NewBackend(conn, conn)
					if _, err := backend.ReceiveStartupMessage(); err == nil {
						backend.Send(&pgproto3.ErrorResponse{Severity: "FATAL", Code: code, Message: "private database detail"})
						_ = backend.Flush()
					}
					return
				}
				pg, err := netguard.NewDialer(2*time.Second).DialContext(t.Context(), "tcp", upstream)
				if err != nil {
					return
				}
				defer pg.Close()
				go func() { _, _ = io.Copy(pg, conn); _ = pg.Close() }()
				_, _ = io.Copy(conn, pg)
			}()
		}
	}()
	return u.String()
}

func TestDatabaseStartupUnavailable(t *testing.T) {
	receiver, start := migrationProcess(t)
	target := testdb.NewURL(t)
	ln, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	require.NoError(t, err)
	address := ln.Addr().String()
	require.NoError(t, ln.Close())
	out := start("postgres://private-user:private-secret@"+address+"/private-db?sslmode=disable", false)
	require.Contains(t, out, address)
	require.Contains(t, out, "Waiting for PostgreSQL")
	require.Contains(t, out, "cannot reach PostgreSQL")
	require.NotContains(t, out, "private-")
	start(target, true)
	require.Len(t, receiver.all(), 1)
	require.Equal(t, "db_init.unreachable", receiver.all()[0].Operation)
}

func TestDatabaseStartupAuthentication(t *testing.T) {
	receiver, start := migrationProcess(t)
	target := testdb.NewURL(t)
	bad := startupEndpoint(t, target, "28P01", 0)
	out := start(bad, false)
	u, err := url.Parse(bad)
	require.NoError(t, err)
	require.Contains(t, out, u.Host)
	require.Contains(t, out, "password")
	require.NotContains(t, out, "private-")
	require.NotContains(t, out, "private database detail")
	start(target, true)
	require.Len(t, receiver.all(), 1)
	require.Equal(t, "db_init.authentication.28P01", receiver.all()[0].Operation)
}

func TestDatabaseStartupReadOnly(t *testing.T) {
	receiver, start := migrationProcess(t)
	target := testdb.NewURL(t)
	u, err := url.Parse(target)
	require.NoError(t, err)
	q := u.Query()
	q.Set("default_transaction_read_only", "on")
	u.RawQuery = q.Encode()
	require.Contains(t, start(u.String(), false), "writable primary")
	start(target, true)
	require.Len(t, receiver.all(), 1)
	require.Equal(t, "db_init.read_only", receiver.all()[0].Operation)
}

func TestDatabaseStartupWaitsForRecovery(t *testing.T) {
	receiver, start := migrationProcess(t)
	target := testdb.NewURL(t)
	out := start(startupEndpoint(t, target, "57P03", 5*time.Second), true)
	require.Contains(t, out, "Waiting for PostgreSQL")
	start(target, true)
	require.Empty(t, receiver.all())
}

func TestDatabaseStartupNewerSchema(t *testing.T) {
	receiver, start := migrationProcess(t)
	target := testdb.NewURL(t)
	db := testdb.Open(t, target)
	_, err := db.ExecContext(t.Context(), "INSERT INTO schema_versions(version,name) VALUES (9999,'future')")
	require.NoError(t, err)
	require.Contains(t, start(target, false), "newer")
	_, err = db.ExecContext(t.Context(), "DELETE FROM schema_versions WHERE version=9999")
	require.NoError(t, err)
	start(target, true)
	require.Len(t, receiver.all(), 1)
	require.Equal(t, "db_migrate.incompatible_version", receiver.all()[0].Operation)
}

// Rebuild the three released schemas from their migration cutoffs. Commit
// each file separately, as the original release did.
func TestDatabaseStartupUpgrade(t *testing.T) {
	for tag, last := range map[string]int64{"v9.2.1": 71, "v9.24.0": 98, "v9.41.0": 116} {
		t.Run(tag, func(t *testing.T) {
			receiver, start := migrationProcess(t)
			ctx := t.Context()
			target := testdb.NewEmptyURL(t)
			pool, err := database.OpenPool(ctx, target, "migrate")
			require.NoError(t, err)
			defer pool.Close()
			versions, err := database.SchemaVersions()
			require.NoError(t, err)
			for _, v := range versions {
				if v > last {
					break
				}
				require.NoError(t, pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
					return database.ApplySchemaTx(ctx, tx, []int64{v})
				}))
			}
			db := testdb.Open(t, target)
			_, err = db.ExecContext(ctx, `
    INSERT INTO users (id,email,created_at) VALUES ('u','u@example.test',now()),('v','v@example.test',now());
    INSERT INTO organizations (id,name,created_by) VALUES ('o','Org','u');
    INSERT INTO workspaces (id,organization_id,name) VALUES ('w','o','Space');
    INSERT INTO publications (id,workspace_id,created_by,title,source_content) VALUES ('p','w','u','Draft','本文');
    INSERT INTO publication_segments (id,publication_id,position,body,settings_json)
      VALUES ('s','p',0,repeat('長い文章 ',1000),'{"cover_media_id":null,"caption_tracks":[{},null]}');
    INSERT INTO jobs (id,type,status,payload,run_at)
      SELECT 'j'||i,'engagement_action','completed','{"account_id":"gone","message":null}',now() FROM generate_series(1,1000) i;`)
			require.NoError(t, err)
			if last >= 98 {
				_, err = db.ExecContext(ctx, `
      INSERT INTO tracked_link_addresses(domain,slug) VALUES ('example.org','a'),('example.org','b');
      INSERT INTO tracked_links(id,workspace_id,domain,slug,destination,created_by)
       SELECT slug,'w',domain,slug,'https://example.test/'||repeat('a',3800),'u' FROM tracked_link_addresses;`)
				require.NoError(t, err)
			}
			if last == 116 {
				_, err = db.ExecContext(ctx, `
     INSERT INTO founder_conversations(user_id,channel_id,founder_id) VALUES ('u','1','2'),('v','1','2');
     INSERT INTO founder_messages(user_id,body,request_id)
      SELECT id,'Hello','11111111-1111-1111-1111-111111111111' FROM users;`)
				require.NoError(t, err)
				lock, err := db.BeginTx(ctx, nil)
				require.NoError(t, err)
				defer func() { _ = lock.Rollback() }()
				_, err = lock.ExecContext(ctx, "LOCK TABLE founder_messages IN ACCESS SHARE MODE")
				require.NoError(t, err)
				u, err := url.Parse(target)
				require.NoError(t, err)
				q := u.Query()
				q.Set("lock_timeout", "150ms")
				u.RawQuery = q.Encode()
				require.Contains(t, start(u.String(), false), "0117")
				require.Len(t, receiver.all(), 1)
				require.Equal(t, "db_migrate.schema_0117.lock_unavailable.55P03", receiver.all()[0].Operation)
				require.NoError(t, lock.Rollback())
				var applied bool
				require.NoError(t, db.QueryRowContext(ctx, "SELECT EXISTS (SELECT FROM schema_versions WHERE version=117)").Scan(&applied))
				require.False(t, applied)
			}
			start(target, true)
			require.NoError(t, database.RequireCurrentSchema(ctx, db))
			var jobs int
			require.NoError(t, db.QueryRowContext(ctx, "SELECT count(*) FROM jobs WHERE workspace_id IS NULL AND type='engagement_action'").Scan(&jobs))
			require.Equal(t, 1000, jobs)
			start(target, true)
			if last != 116 {
				require.Empty(t, receiver.all())
			} else {
				require.Len(t, receiver.all(), 1)
			}
		})
	}
}
