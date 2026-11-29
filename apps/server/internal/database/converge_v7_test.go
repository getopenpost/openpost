package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// schemaCatalog lists the public schema's structure, one line per object.
// Column order is left out: convergence does not rebuild tables to reorder them.
const schemaCatalog = `
SELECT 'table ' || c.relname || ' ' || c.relpersistence::text
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
UNION ALL
SELECT format('column %s.%s %s not_null=%s default=%s identity=%s generated=%s', c.relname, a.attname,
	format_type(a.atttypid, a.atttypmod), a.attnotnull, coalesce(pg_get_expr(d.adbin, d.adrelid), '-'),
	a.attidentity::text, a.attgenerated::text)
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE a.attnum > 0 AND NOT a.attisdropped
UNION ALL
SELECT format('constraint %s.%s %s', c.relname, co.conname, pg_get_constraintdef(co.oid))
FROM pg_constraint co JOIN pg_class c ON c.oid = co.conrelid AND c.relnamespace = 'public'::regnamespace
UNION ALL
SELECT 'index ' || pg_get_indexdef(i.indexrelid)
FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid AND c.relnamespace = 'public'::regnamespace
UNION ALL
SELECT 'trigger ' || pg_get_triggerdef(t.oid)
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid AND c.relnamespace = 'public'::regnamespace
WHERE NOT t.tgisinternal
UNION ALL
SELECT format('function %s(%s) %s', p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid)))
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
	AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
ORDER BY 1`

func catalogLines(t *testing.T, db *bun.DB) []string {
	t.Helper()
	var lines []string
	require.NoError(t, db.NewRaw(schemaCatalog).Scan(t.Context(), &lines))
	return lines
}

// legacyV7Tables recreates the v7 Post tables that long-lived installs still
// carry, with the types v7 gave them.
const legacyV7Tables = `
CREATE TABLE posts (
	id varchar NOT NULL PRIMARY KEY,
	workspace_id varchar NOT NULL,
	created_by varchar NOT NULL,
	publication_id varchar,
	content varchar NOT NULL,
	parent_post_id varchar,
	status varchar NOT NULL,
	created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX posts_media_delivery_owner_idx ON posts (id, workspace_id);
CREATE TABLE post_destinations (
	id varchar NOT NULL PRIMARY KEY,
	post_id varchar NOT NULL,
	social_account_id varchar NOT NULL,
	status varchar NOT NULL
);
CREATE TABLE post_variants (id varchar NOT NULL PRIMARY KEY, post_id varchar NOT NULL, content varchar NOT NULL, media_ids varchar NOT NULL);
CREATE TABLE post_media (post_id varchar NOT NULL, media_id varchar NOT NULL, PRIMARY KEY (post_id, media_id));
CREATE TABLE post_media_deliveries (
	workspace_id text NOT NULL,
	post_id text NOT NULL,
	media_id text NOT NULL,
	PRIMARY KEY (post_id, media_id),
	FOREIGN KEY (post_id, workspace_id) REFERENCES posts (id, workspace_id) ON DELETE CASCADE
);
CREATE TABLE thread_drafts (post_id varchar NOT NULL PRIMARY KEY, draft_json varchar NOT NULL, created_at timestamp NOT NULL);
`

// seedDriftedV7Database gives an empty database a final v7 schema with the
// kinds of drift found on a production install migrated since early v7.
func seedDriftedV7Database(t *testing.T, db *bun.DB) {
	t.Helper()
	seedV7Database(t, db, 184)
	_, err := db.ExecContext(t.Context(), legacyV7Tables+`
		-- Hand-written v7 migrations created text and integer columns where
		-- Bun created character varying and bigint.
		DROP TRIGGER jobs_active_publication_scope_bind ON jobs;
		ALTER TABLE jobs ALTER COLUMN scope_id TYPE text, ALTER COLUMN scope_id SET DEFAULT ''::text;
		CREATE TRIGGER jobs_active_publication_scope_bind BEFORE INSERT OR UPDATE OF type, status, scope_id, payload ON jobs
			FOR EACH ROW EXECUTE FUNCTION openpost_bind_active_publication_job_scope();
		ALTER TABLE media_attachments ALTER COLUMN duration_ms TYPE integer;
		ALTER TABLE design_documents ALTER COLUMN export_quality TYPE real;
		ALTER TABLE users ALTER COLUMN username TYPE text;
		ALTER TABLE workspace_members ALTER COLUMN status TYPE text;
		-- Defaults and NOT NULL.
		ALTER TABLE workspaces ALTER COLUMN media_cleanup_days SET DEFAULT 0;
		ALTER TABLE workspaces ALTER COLUMN avatar_url SET DEFAULT '', ALTER COLUMN avatar_url SET NOT NULL;
		ALTER TABLE renditions ALTER COLUMN target_key SET DEFAULT '';
		ALTER TABLE workspace_members ALTER COLUMN created_at DROP NOT NULL, ALTER COLUMN created_at DROP DEFAULT;
		-- Missing and extra indexes and constraints, and a missing column.
		DROP INDEX publications_workspace_status_idx;
		CREATE INDEX jobs_created_at_extra_idx ON jobs (created_at);
		ALTER TABLE design_documents ADD CONSTRAINT design_documents_source_media_id_fkey
			FOREIGN KEY (source_media_id) REFERENCES media_attachments (id) ON DELETE SET NULL;
		ALTER TABLE prompts DROP COLUMN example;

		INSERT INTO workspaces (id, name, avatar_url) VALUES ('ws-1', 'Studio', '');
		INSERT INTO users (id, email, username) VALUES ('user-1', 'ana@example.com', 'ana');
		INSERT INTO workspace_members (workspace_id, user_id, role, created_at) VALUES ('ws-1', 'user-1', 'admin', NULL);
		INSERT INTO publications (id, workspace_id, created_by, title, source_content)
			VALUES ('legacy-publication:post-1', 'ws-1', 'user-1', 'Launch', 'Hello');
		INSERT INTO posts (id, workspace_id, created_by, publication_id, content, status)
			VALUES ('post-1', 'ws-1', 'user-1', 'legacy-publication:post-1', 'Hello', 'published');
		INSERT INTO post_destinations (id, post_id, social_account_id, status) VALUES ('dest-1', 'post-1', 'acct-1', 'published');
		INSERT INTO post_media_deliveries (workspace_id, post_id, media_id) VALUES ('ws-1', 'post-1', 'media-1');
		-- A draft whose Post was deleted.
		INSERT INTO thread_drafts (post_id, draft_json, created_at) VALUES ('post-gone', 'v1:{}', now());
	`)
	require.NoError(t, err)
}

func TestMigrateConvergesADriftedV7SchemaToTheFreshSchema(t *testing.T) {
	t.Parallel()
	fresh := testdb.Open(t, testdb.NewEmptyURL(t))
	require.NoError(t, database.Migrate(t.Context(), fresh))
	drifted := testdb.Open(t, testdb.NewEmptyURL(t))
	seedDriftedV7Database(t, drifted)

	require.NoError(t, database.Migrate(t.Context(), drifted))

	require.Equal(t, catalogLines(t, fresh), catalogLines(t, drifted))
	for _, table := range []string{"posts", "post_destinations", "post_variants", "post_media", "post_media_deliveries", "thread_drafts", "schema_migrations"} {
		require.False(t, tableExists(t, drifted, table), table)
	}
	var publications int
	require.NoError(t, drifted.NewRaw("SELECT count(*) FROM publications WHERE id = 'legacy-publication:post-1'").Scan(t.Context(), &publications))
	require.Equal(t, 1, publications, "the Publication a legacy Post became stays")
	var memberCreatedAt int
	require.NoError(t, drifted.NewRaw("SELECT count(*) FROM workspace_members WHERE created_at IS NOT NULL").Scan(t.Context(), &memberCreatedAt))
	require.Equal(t, 1, memberCreatedAt, "a NULL in a column that becomes NOT NULL takes the default")
}

func TestMigrateKeepsADriftedV7SchemaWhenItCannotBeConverged(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		drift string
		want  string
	}{
		"legacy post without a publication": {
			drift: legacyV7Tables + `INSERT INTO posts (id, workspace_id, created_by, publication_id, content, status)
				VALUES ('post-1', 'ws-1', 'user-1', NULL, 'Hello', 'draft'), ('post-2', 'ws-1', 'user-1', 'pub-gone', 'Hi', 'draft')`,
			want: "posts: 2 rows have no Publication (ids post-1, post-2)",
		},
		"pending legacy publish job": {
			drift: legacyV7Tables + `INSERT INTO jobs (id, type, status, scope_id, payload, run_at)
				VALUES ('job-1', 'publish_post', 'pending', 'post-1', '{"post_id":"post-1"}', now())`,
			want: "jobs: 1 publish_post jobs are still pending",
		},
		"unknown table and column": {
			drift: `CREATE TABLE team_notes (id text PRIMARY KEY); ALTER TABLE workspaces ADD COLUMN crm_id text`,
			want:  "column workspaces.crm_id, table team_notes",
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			db := testdb.Open(t, testdb.NewEmptyURL(t))
			seedV7Database(t, db, 184)
			_, err := db.ExecContext(t.Context(), tc.drift)
			require.NoError(t, err)

			require.ErrorContains(t, database.Migrate(t.Context(), db), tc.want)
			require.True(t, tableExists(t, db, "schema_migrations"), "the failed convergence rolls back")
			var converged int
			require.NoError(t, db.NewRaw("SELECT count(*) FROM schema_versions WHERE version = 20").Scan(t.Context(), &converged))
			require.Zero(t, converged)
		})
	}
}
