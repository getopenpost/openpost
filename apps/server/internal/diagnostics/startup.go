package diagnostics

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"regexp"
	"slices"
	"strings"
	"syscall"

	"github.com/openpost/backend/internal/database"
)

// The operation is also the grouping key. Dotted operations work with the
// strict JSON decoders in older receivers. Never send an arbitrary SQLSTATE:
// a database function can raise a code of its own.
type startupCause struct {
	title, action string
	states        string
}

var startupCauses = map[string]startupCause{
	"missing_address":      {"No database address is set", "Set OPENPOST_DATABASE_URL to your PostgreSQL 17 database or use the official image with its bundled database.", ""},
	"invalid_address":      {"OpenPost cannot read the database address", "Check OPENPOST_DATABASE_URL and encode special characters in the password.", ""},
	"dns":                  {"The database host could not be found", "Check the host in OPENPOST_DATABASE_URL. In Compose, use the database service name.", ""},
	"unreachable":          {"OpenPost cannot reach PostgreSQL", "Check that the server is running and that OpenPost can reach its host and port.", "08001 08006 08000 08003 08004 08007 08P01"},
	"starting":             {"PostgreSQL is still starting or shutting down", "Check the PostgreSQL logs and restart OpenPost when the database is ready.", "57P03 57P01 57P02"},
	"connections_full":     {"PostgreSQL has no free connections", "Stop unused database clients or ask the database provider for more connections.", "53300"},
	"tls":                  {"OpenPost cannot verify the database connection", "Check the database hostname, TLS mode and provider certificate.", ""},
	"authentication":       {"PostgreSQL refused the sign-in", "Check the username and password in OPENPOST_DATABASE_URL and allow connections from OpenPost.", "28P01 28000"},
	"missing_database":     {"PostgreSQL could not find the database", "Check the database name in OPENPOST_DATABASE_URL. For a first install, create the database first.", "3D000"},
	"postgres_version":     {"PostgreSQL is too old", "Back up the database and upgrade PostgreSQL to version 17.", ""},
	"read_only":            {"The database is read-only", "Point OPENPOST_DATABASE_URL at the writable primary database.", "25006"},
	"extension":            {"A required PostgreSQL extension is unavailable", "Ask the database administrator to enable citext, pg_trgm and unaccent in this database.", "0A000 58P01 42501"},
	"permission_denied":    {"OpenPost cannot change the database", "Run the upgrade as the owner of the OpenPost tables and check permission to create objects in the schema.", "42501"},
	"disk_full":            {"The database disk is full", "Free space or expand the volume before restarting. Keep the database files.", "53100"},
	"storage":              {"OpenPost cannot write to its data folder", "Check the volume permissions and remove any Compose user override.", ""},
	"bundled_busy":         {"Another OpenPost process is using the bundled database", "Stop the other container before restarting this one. Keep the data volume.", ""},
	"bundled":              {"The bundled database could not start", "Check the PostgreSQL logs above, free space and permissions on the data volume.", ""},
	"lock_unavailable":     {"Another connection blocked the database upgrade", "Wait for the other upgrade to finish or stop the old OpenPost process, then restart.", "55P03 40P01 40001"},
	"canceled":             {"PostgreSQL stopped the upgrade before it finished", "Check for a blocking connection or a short statement timeout. Allow the upgrade more time and restart.", "57014"},
	"duplicate_table":      {"A database object already exists", "Check that this is the right database and that any restore finished. Do not drop tables.", "42P07 42710 42701 42723"},
	"duplicate_value":      {"Duplicate values blocked the database upgrade", "Back up the database and check the affected records for duplicates before retrying.", "23505"},
	"foreign_key":          {"A record refers to missing data", "Check that the restore included all related records before retrying.", "23503"},
	"check_violation":      {"A record does not meet the new database rules", "Back up the database and check the affected record before retrying.", "23514 23502 23P01"},
	"invalid_data":         {"The upgrade could not read a stored value", "Keep a backup and check the affected data before retrying.", "22P02 22001 22003 22007 22008 22021 22023 22P05 54000 54011"},
	"invalid_json":         {"The upgrade found invalid JSON", "Keep the original backup and repair the affected JSON before retrying.", "P0001"},
	"duplicate_identity":   {"Email addresses or Social Set names differ only in case", "Back up the database and resolve duplicate names or addresses before retrying.", "P0001"},
	"schema_missing":       {"The database is missing part of the OpenPost schema", "Check the database and restore. Run openpost migrate with the matching release before starting web and worker.", "42P01 42703 42883 3F000"},
	"incompatible_version": {"The database needs a matching OpenPost build", "Use the release that last upgraded this database or a compatible newer release.", ""},
	"legacy_version":       {"The database needs a v7 upgrade first", "Back up the database and start OpenPost v7.45.0 once before upgrading.", ""},
	"sqlite_inspect":       {"OpenPost could not check the v7 database", "Check the SQLite file and its permissions before restarting.", ""},
	"sqlite_preflight":     {"OpenPost could not read the v7 data", "Keep the SQLite file and check the original encryption key.", ""},
	"sqlite_import":        {"OpenPost could not import the v7 database", "Keep the SQLite file and its backup. Check the import error before restarting.", ""},
	"sqlite_finalize":      {"The v7 data was copied but the SQLite file could not be renamed", "Keep the PostgreSQL database. Check the SQLite folder permissions and restart.", ""},
	"db_migrate":           {"A database upgrade blocked startup", "Keep a backup and check the database logs before restarting.", ""},
	"upgrade_failed":       {"PostgreSQL could not finish the upgrade", "Keep a backup and check the PostgreSQL logs for errors or resource limits.", "P0001 0A000 58P01 53200 53400"},
	"db_init":              {"OpenPost could not connect to its database", "Check the database address, TLS settings and server logs.", ""},
}

var schemaStage = regexp.MustCompile(`^schema_[0-9]{4}$`)

// StartupAdvice accepts the original stage-only reports as well as schema,
// reason and SQLSTATE suffixes. The same words appear locally and in Owner.
func StartupAdvice(operation string) (title, action string, ok bool) {
	stage, tail, _ := strings.Cut(operation, ".")
	if stage != "db_init" && stage != "db_migrate" {
		return "", "", false
	}
	if tail == "" {
		tail = stage
	}
	reason, state, _ := strings.Cut(tail, ".")
	if stage == "db_migrate" && schemaStage.MatchString(reason) {
		reason, state, _ = strings.Cut(state, ".")
		if reason == "" {
			reason = stage
		}
	}
	cause, ok := startupCauses[reason]
	if !ok || state != "" && !hasState(cause, state) || strings.HasSuffix(operation, ".") {
		return "", "", false
	}
	return cause.title, cause.action, true
}

func hasState(cause startupCause, code string) bool {
	return len(code) == 5 && slices.Contains(strings.Fields(cause.states), code)
}

// DatabaseStartupOperation classifies typed failures only. The caller supplies
// the local startup stage, never the connection string or a server message.
func DatabaseStartupOperation(stage string, err error) string {
	var migration *database.MigrationError
	var version int64
	if errors.As(err, &migration) {
		version = migration.Version
		stage = fmt.Sprintf("db_migrate.schema_%04d", version)
	}
	code := database.ErrorCode(err)
	reason := startupReason(version, code, err)
	if reason == "" {
		return stage
	}
	if base, _, ok := strings.Cut(stage, "."); ok && version == 0 {
		stage = base
	}
	stage += "." + reason
	if hasState(startupCauses[reason], code) {
		stage += "." + code
	}
	return stage
}

func startupReason(version int64, code string, err error) string {
	switch {
	case errors.Is(err, database.ErrUnknownSchema):
		return "incompatible_version"
	case errors.Is(err, database.ErrV7SchemaTooOld):
		return "legacy_version"
	case errors.Is(err, database.ErrDatabaseURLRequired):
		return "missing_address"
	case errors.Is(err, database.ErrInvalidDatabaseURL):
		return "invalid_address"
	case errors.Is(err, database.ErrPostgresVersion):
		return "postgres_version"
	case errors.Is(err, database.ErrReadOnly):
		return "read_only"
	case errors.Is(err, database.ErrSchemaMissing):
		return "schema_missing"
	case errors.Is(err, syscall.ENOSPC), errors.Is(err, syscall.EDQUOT):
		return "disk_full"
	case errors.Is(err, fs.ErrPermission), errors.Is(err, syscall.EROFS):
		return "storage"
	case errors.Is(err, syscall.EWOULDBLOCK):
		return "bundled_busy"
	case code != "":
		return sqlStartupReason(version, code)
	default:
		return connectionReason(err)
	}
}

func connectionReason(err error) string {
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	var network net.Error
	switch {
	case errors.As(err, &dns):
		return "dns"
	case errors.As(err, &cert):
		return "tls"
	case errors.As(err, &network), errors.Is(err, context.DeadlineExceeded):
		return "unreachable"
	default:
		return ""
	}
}

func sqlStartupReason(version int64, code string) string {
	switch {
	case version == 2 && hasState(startupCauses["extension"], code):
		return "extension"
	case code == "P0001" && version == 11:
		return "invalid_json"
	case code == "P0001" && version == 30:
		return "duplicate_identity"
	}

	for reason, cause := range startupCauses {
		switch reason {
		case "extension", "invalid_json", "duplicate_identity":
			continue
		}
		if hasState(cause, code) {
			return reason
		}
	}

	return ""
}
