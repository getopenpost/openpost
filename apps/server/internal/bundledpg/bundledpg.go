//go:build unix

// Package bundledpg runs the PostgreSQL server that ships in the OpenPost
// container image as a child process. It listens only on a Unix socket in a
// private temporary directory; OpenPost connects to it with a generated
// password.
package bundledpg

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	// DatabaseName and RoleName are what OpenPost uses inside the bundled server.
	DatabaseName = "openpost"
	RoleName     = "openpost"

	superuser    = "postgres"
	port         = 5432
	passwordFile = "openpost-password"
	lockFile     = "openpost.lock"

	startTimeout = 2 * time.Minute
	smartTimeout = 10 * time.Second
	fastTimeout  = 30 * time.Second

	// maxSocketPath stays under the smallest sun_path limit (104 on macOS).
	maxSocketPath = 100
)

// Binaries are the PostgreSQL server programs the bundled mode needs.
var Binaries = []string{"postgres", "initdb"}

// Available reports whether the PostgreSQL server programs are on PATH.
func Available() bool {
	for _, name := range Binaries {
		if _, err := exec.LookPath(name); err != nil {
			return false
		}
	}
	return true
}

// DataDir is where the bundled server keeps its files: a postgres folder next
// to the media folder, which is /data/postgres in the container image.
func DataDir(mediaPath string) string {
	absolute, err := filepath.Abs(mediaPath)
	if err != nil {
		absolute = mediaPath
	}
	return filepath.Join(filepath.Dir(absolute), "postgres")
}

// Server is a running bundled PostgreSQL.
type Server struct {
	dataDir   string
	socketDir string
	password  string
	cmd       *exec.Cmd
	lock      *os.File
	exited    chan struct{}
	exitErr   error
	stopOnce  sync.Once
	logf      func(string, ...any)
}

// Start initializes the data directory on first use, starts PostgreSQL and
// waits until it accepts connections with the OpenPost database in place.
func Start(ctx context.Context, dataDir string, logf func(string, ...any)) (*Server, error) {
	if logf == nil {
		logf = log.Printf
	}
	if os.Geteuid() == 0 {
		return nil, errors.New("the bundled PostgreSQL cannot run as root: start the container without a root user override, or set OPENPOST_DATABASE_URL")
	}
	if !Available() {
		return nil, errors.New("OPENPOST_DATABASE_URL is not set and no PostgreSQL server programs are installed: set OPENPOST_DATABASE_URL to a PostgreSQL 17 database, or run the official container image, which bundles PostgreSQL")
	}
	if err := os.MkdirAll(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create the bundled PostgreSQL directory: %w", err)
	}
	if err := os.Chmod(dataDir, 0o700); err != nil {
		return nil, fmt.Errorf("secure the bundled PostgreSQL directory: %w", err)
	}
	lock, err := lockDataDir(dataDir)
	if err != nil {
		return nil, err
	}
	server := &Server{dataDir: dataDir, lock: lock, logf: logf, exited: make(chan struct{})}
	started := false
	defer func() {
		if !started {
			_ = lock.Close()
		}
	}()

	if err := server.initialize(ctx); err != nil {
		return nil, err
	}
	socketDir, err := socketDirectory(dataDir)
	if err != nil {
		return nil, err
	}
	server.socketDir = socketDir
	clearStalePID(filepath.Join(dataDir, "data", "postmaster.pid"), logf)
	clearStalePID(filepath.Join(socketDir, ".s.PGSQL."+strconv.Itoa(port)+".lock"), logf)
	if err := server.launch(ctx); err != nil {
		return nil, err
	}
	if err := server.waitReady(ctx); err != nil {
		server.Stop()
		return nil, err
	}
	if err := server.ensureDatabase(ctx); err != nil {
		server.Stop()
		return nil, err
	}
	started = true
	logf("Bundled PostgreSQL is ready in %s", dataDir)
	return server, nil
}

// URL is the connection string OpenPost uses for the bundled server.
func (s *Server) URL() string {
	return s.urlFor(RoleName, DatabaseName)
}

func (s *Server) urlFor(role, database string) string {
	query := url.Values{}
	query.Set("host", s.socketDir)
	query.Set("port", strconv.Itoa(port))
	query.Set("sslmode", "disable")
	return (&url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(role, s.password),
		Host:     "",
		Path:     "/" + database,
		RawQuery: query.Encode(),
	}).String()
}

// lockDataDir keeps two OpenPost processes, including ones in separate
// containers sharing the volume, from running PostgreSQL on one directory.
func lockDataDir(dataDir string) (*os.File, error) {
	file, err := os.OpenFile(filepath.Join(dataDir, lockFile), os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open the bundled PostgreSQL lock: %w", err)
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("the bundled PostgreSQL in %s is in use by another OpenPost process: %w", dataDir, err)
	}
	return file, nil
}

func (s *Server) initialize(ctx context.Context) error {
	pgdata := s.pgdata()
	passwordPath := filepath.Join(s.dataDir, passwordFile)
	if _, err := os.Stat(filepath.Join(pgdata, "PG_VERSION")); err == nil {
		raw, err := os.ReadFile(passwordPath)
		if err != nil {
			return fmt.Errorf("read the bundled PostgreSQL password: %w", err)
		}
		s.password = strings.TrimSpace(string(raw))
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("inspect the bundled PostgreSQL data: %w", err)
	}

	// A first start that stopped half way leaves an incomplete cluster; initdb
	// needs an empty directory.
	if err := os.RemoveAll(pgdata); err != nil {
		return fmt.Errorf("clear an incomplete bundled PostgreSQL directory: %w", err)
	}
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return err
	}
	s.password = hex.EncodeToString(secret)
	if err := writePrivate(passwordPath, s.password+"\n"); err != nil {
		return fmt.Errorf("store the bundled PostgreSQL password: %w", err)
	}
	s.logf("Initializing the bundled PostgreSQL in %s", pgdata)
	cmd := exec.CommandContext(ctx, "initdb",
		"--pgdata", pgdata,
		"--username", superuser,
		"--pwfile", passwordPath,
		"--auth", "scram-sha-256",
		"--encoding", "UTF8",
		"--locale", "C",
		"--no-instructions",
	)
	cmd.Env = childEnvironment()
	output, err := cmd.CombinedOutput()
	if err != nil {
		for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
			s.logf("initdb: %s", line)
		}
		return fmt.Errorf("initialize the bundled PostgreSQL: %w", err)
	}
	return nil
}

func (s *Server) pgdata() string {
	return filepath.Join(s.dataDir, "data")
}

func writePrivate(path, content string) error {
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, []byte(content), 0o600); err != nil {
		return err
	}
	return os.Rename(temporary, path)
}

// socketDirectory is a private directory under the system temporary
// directory, never the data directory: /data can be a Docker Desktop, SMB or
// NFS share that cannot hold Unix sockets. It is keyed by the data directory,
// so servers for different data directories never share a socket.
func socketDirectory(dataDir string) (string, error) {
	absolute, err := filepath.Abs(dataDir)
	if err != nil {
		absolute = dataDir
	}
	sum := sha256.Sum256([]byte(absolute))
	name := "openpost-pg-" + strconv.Itoa(os.Getuid()) + "-" + hex.EncodeToString(sum[:6])
	dir := filepath.Join(os.TempDir(), name)
	if len(filepath.Join(dir, ".s.PGSQL."+strconv.Itoa(port))) > maxSocketPath {
		dir = filepath.Join("/tmp", name)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", fmt.Errorf("create the bundled PostgreSQL socket directory: %w", err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return "", fmt.Errorf("secure the bundled PostgreSQL socket directory: %w", err)
	}
	return dir, nil
}

// clearStalePID removes a PostgreSQL lock file (postmaster.pid or the
// socket's lock) when the process it names is alive but is not PostgreSQL,
// which happens when a container restart reuses the PID. PostgreSQL itself
// removes files whose process is gone, and refuses to start while another
// postmaster really runs.
func clearStalePID(path string, logf func(string, ...any)) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	first, _, _ := strings.Cut(string(raw), "\n")
	pid, err := strconv.Atoi(strings.TrimSpace(first))
	if err != nil || pid <= 0 {
		return
	}
	if syscall.Kill(pid, 0) != nil {
		return
	}
	comm, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "comm"))
	if err != nil || strings.TrimSpace(string(comm)) == "postgres" {
		return
	}
	if err := os.Remove(path); err == nil {
		logf("Removed a stale bundled PostgreSQL lock file left by PID %d", pid)
	}
}

func (s *Server) launch(ctx context.Context) error {
	args := []string{
		"-D", s.pgdata(),
		"-c", "listen_addresses=",
		"-c", "port=" + strconv.Itoa(port),
		"-c", "unix_socket_directories=" + s.socketDir,
		"-c", "unix_socket_permissions=0700",
		"-c", "max_connections=50",
		// An instance backup restore recreates the whole schema in one
		// transaction and locks every table and index at once.
		"-c", "max_locks_per_transaction=512",
		"-c", "shared_buffers=128MB",
		"-c", "work_mem=8MB",
		"-c", "maintenance_work_mem=64MB",
		"-c", "effective_cache_size=512MB",
		"-c", "max_wal_size=1GB",
		"-c", "min_wal_size=80MB",
		"-c", "wal_compression=on",
		"-c", "logging_collector=off",
		"-c", "log_destination=stderr",
		"-c", "log_line_prefix=[%p] ",
		"-c", "log_timezone=UTC",
		"-c", "timezone=UTC",
	}
	// Stop owns the server's lifetime: ending the start-up context must not
	// kill it.
	cmd := exec.CommandContext(context.WithoutCancel(ctx), "postgres", args...)
	cmd.Env = childEnvironment()
	cmd.SysProcAttr = childProcessAttributes()
	output, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	cmd.Stdout = cmd.Stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start the bundled PostgreSQL: %w", err)
	}
	s.cmd = cmd
	logsDone := make(chan struct{})
	go func() {
		defer close(logsDone)
		forwardLogs(output, s.logf)
	}()
	go func() {
		<-logsDone
		s.exitErr = cmd.Wait()
		close(s.exited)
	}()
	return nil
}

func forwardLogs(output io.Reader, logf func(string, ...any)) {
	scanner := bufio.NewScanner(output)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	for scanner.Scan() {
		logf("postgres: %s", scanner.Text())
	}
}

// childEnvironment drops libpq variables that would point the server tools
// somewhere else.
func childEnvironment() []string {
	environment := make([]string, 0, len(os.Environ()))
	for _, entry := range os.Environ() {
		if strings.HasPrefix(entry, "PG") {
			continue
		}
		environment = append(environment, entry)
	}
	return environment
}

func (s *Server) waitReady(ctx context.Context) error {
	deadline := time.Now().Add(startTimeout)
	for {
		connectCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		conn, err := pgx.Connect(connectCtx, s.urlFor(superuser, "postgres"))
		cancel()
		if err == nil {
			_ = conn.Close(ctx)
			return nil
		}
		select {
		case <-s.exited:
			return fmt.Errorf("the bundled PostgreSQL exited during startup (%v); see the postgres log lines above", s.exitErr)
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("the bundled PostgreSQL did not accept connections within %s: %w", startTimeout, err)
		}
	}
}

// ensureDatabase creates the OpenPost role and database once. The role owns
// the database, so it can create the trusted extensions the schema needs.
func (s *Server) ensureDatabase(ctx context.Context) error {
	conn, err := pgx.Connect(ctx, s.urlFor(superuser, "postgres"))
	if err != nil {
		return fmt.Errorf("connect to the bundled PostgreSQL: %w", err)
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }()
	var roleExists bool
	if err := conn.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)", RoleName).Scan(&roleExists); err != nil {
		return err
	}
	if !roleExists {
		// CREATE ROLE takes no parameters; the password is generated hex.
		if _, err := conn.Exec(ctx, fmt.Sprintf("CREATE ROLE %s LOGIN PASSWORD '%s'", pgx.Identifier{RoleName}.Sanitize(), s.password)); err != nil {
			return fmt.Errorf("create the bundled PostgreSQL role: %w", err)
		}
	}
	var databaseExists bool
	if err := conn.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)", DatabaseName).Scan(&databaseExists); err != nil {
		return err
	}
	if !databaseExists {
		if _, err := conn.Exec(ctx, fmt.Sprintf("CREATE DATABASE %s OWNER %s ENCODING 'UTF8' TEMPLATE template0",
			pgx.Identifier{DatabaseName}.Sanitize(), pgx.Identifier{RoleName}.Sanitize())); err != nil {
			return fmt.Errorf("create the bundled PostgreSQL database: %w", err)
		}
	}
	return nil
}

// Stop shuts PostgreSQL down: a smart shutdown that waits for clients, then a
// fast one that disconnects them, then an immediate one as a last resort.
func (s *Server) Stop() {
	s.stopOnce.Do(func() {
		defer func() { _ = s.lock.Close() }()
		if s.cmd == nil || s.cmd.Process == nil {
			return
		}
		for _, step := range []struct {
			signal  syscall.Signal
			name    string
			timeout time.Duration
		}{
			{syscall.SIGTERM, "smart", smartTimeout},
			{syscall.SIGINT, "fast", fastTimeout},
			{syscall.SIGQUIT, "immediate", 5 * time.Second},
		} {
			if err := s.cmd.Process.Signal(step.signal); err != nil && !errors.Is(err, os.ErrProcessDone) {
				s.logf("Signal the bundled PostgreSQL for a %s shutdown: %v", step.name, err)
			}
			select {
			case <-s.exited:
				s.logf("Bundled PostgreSQL stopped")
				return
			case <-time.After(step.timeout):
				s.logf("Bundled PostgreSQL did not finish a %s shutdown within %s", step.name, step.timeout)
			}
		}
	})
}
