package workspacedeletion

import (
	"database/sql"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Designs protect the media they use (ON DELETE RESTRICT). Deleting their
// Workspace must still remove the media, the designs and their revisions.
func TestDeleteWorkspaceDataRemovesDesignsThatProtectMedia(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, password_hash) VALUES ('user-1', 'owner@example.com', 'x')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Organization', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Workspace')`,
		`INSERT INTO media_attachments (id, workspace_id, file_path) VALUES ('media-1', 'ws-1', 'a.png')`,
		`INSERT INTO design_documents (id, workspace_id, created_by_id, title, width_px, height_px, cover_preview_media_id) VALUES ('design-1', 'ws-1', 'user-1', 'Design', 1, 1, 'media-1')`,
		`INSERT INTO design_pages (id, design_document_id, name, display_order) VALUES ('page-1', 'design-1', 'Page', 0)`,
		`INSERT INTO design_media_references (design_document_id, design_page_id, media_id) VALUES ('design-1', 'page-1', 'media-1')`,
		`INSERT INTO design_revisions (id, design_document_id, revision, kind, snapshot, created_by_id) VALUES ('revision-1', 'design-1', 1, 'manual', '{}', 'user-1')`,
		`INSERT INTO design_revision_media_references (revision_id, media_id) VALUES ('revision-1', 'media-1')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	_, err := db.ExecContext(ctx, `DELETE FROM media_attachments WHERE id = 'media-1'`)
	require.Error(t, err, "a design still protects its media")

	tx, err := db.BeginTx(ctx, &sql.TxOptions{})
	require.NoError(t, err)
	require.NoError(t, DeleteWorkspaceData(ctx, tx, []string{"ws-1"}))
	require.NoError(t, tx.Commit())

	for _, table := range []string{"workspaces", "media_attachments", "design_documents", "design_pages", "design_revisions", "design_media_references", "design_revision_media_references"} {
		var count int
		require.NoError(t, db.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&count))
		require.Zero(t, count, table)
	}
}

// Missing a job here lets a deletion go through while work is still running.
func TestInspectPendingWorkFindsEveryJobThatNamesAWorkspaceRecord(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC()
	encryptor := servicecrypto.NewTokenEncryptor("workspace-deletion-inspect-test")

	const (
		legacyToken = "op_inv_ws1_legacy"
		otherToken  = "op_inv_ws2_legacy"
	)
	legacyJobID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("workspace-invitation\x00inv-1:"+hashInvitationToken(legacyToken))).String()
	legacyAcceptURL, err := encryptor.Encrypt("https://openpost.test/invite?token=" + legacyToken)
	require.NoError(t, err)
	legacyPayloadBytes, err := json.Marshal(map[string]any{
		"delivery_id":          legacyJobID,
		"recipient":            "invitee@example.com",
		"accept_url_encrypted": legacyAcceptURL,
	})
	require.NoError(t, err)

	otherLegacyJobID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("workspace-invitation\x00inv-2:"+hashInvitationToken(otherToken))).String()
	otherAcceptURL, err := encryptor.Encrypt("https://openpost.test/invite?token=" + otherToken)
	require.NoError(t, err)
	otherLegacyPayloadBytes, err := json.Marshal(map[string]any{
		"delivery_id":          otherLegacyJobID,
		"recipient":            "other@example.com",
		"accept_url_encrypted": otherAcceptURL,
	})
	require.NoError(t, err)

	seed := []any{
		&models.User{ID: "user-1", Email: "owner@example.com", PasswordHash: "x", CreatedAt: now},
		&models.Organization{ID: "org-1", Name: "Org", CreatedByID: "user-1", CreatedAt: now, UpdatedAt: now},
		&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Primary", Timezone: "UTC", CreatedAt: now},
		&models.Workspace{ID: "ws-2", OrganizationID: "org-1", Name: "Other", Timezone: "UTC", CreatedAt: now},
		&models.SocialAccount{ID: "acct-1", WorkspaceID: "ws-1", Slug: "x-1", Platform: "x", AccountID: "r1", AccountUsername: "u1", AccessTokenEnc: []byte("e"), CreatedAt: now},
		&models.SocialAccount{ID: "acct-2", WorkspaceID: "ws-2", Slug: "x-2", Platform: "x", AccountID: "r2", AccountUsername: "u2", AccessTokenEnc: []byte("e"), CreatedAt: now},
		&models.Publication{ID: "424242", WorkspaceID: "ws-1", CreatedByID: "user-1", Title: "Numeric ID", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, Revision: 1, MetadataJSON: "{}", ReleasePlanJSON: "{}"},
		&models.Publication{ID: "pub-2", WorkspaceID: "ws-2", CreatedByID: "user-1", Title: "Other WS", ContentProfile: models.ContentProfileShortText, Status: models.PublicationStatusDraft, Revision: 1, MetadataJSON: "{}", ReleasePlanJSON: "{}"},
		&models.PublicationSegment{ID: "seg-1", PublicationID: "424242", Body: "Body", SettingsJSON: "{}"},
		&models.Rendition{ID: "rend-1", PublicationID: "424242", SocialAccountID: "acct-1", TargetKey: "x", Platform: "x", Profile: models.ContentProfileShortText, SettingsJSON: "{}", Status: models.RenditionStatusDraft},
		&models.RenditionSegment{ID: "rseg-1", RenditionID: "rend-1", PublicationSegmentID: "seg-1", SourceOverridesJSON: "[]", SettingsJSON: "{}"},
		&models.MediaAttachment{ID: "media-1", WorkspaceID: "ws-1", FilePath: "/uploads/nested/blob-main.jpg", ThumbnailObjectKey: "thumb-direct.webp", ThumbnailsJSON: `{"small":"thumb-map.webp"}`, MimeType: "image/jpeg", CreatedAt: now},
		&models.MediaAttachment{ID: "media-2", WorkspaceID: "ws-2", FilePath: "/uploads/other-blob.jpg", MimeType: "image/jpeg", CreatedAt: now},
		&models.WorkspaceInvitation{ID: "inv-1", WorkspaceID: "ws-1", Email: "invitee@example.com", Role: "editor", InvitedByUserID: "user-1", TokenHash: hashInvitationToken(legacyToken), ExpiresAt: now.Add(time.Hour), EmailDeliveryJobID: "email-job-1", CreatedAt: now},
		&models.WorkspaceInvitation{ID: "inv-2", WorkspaceID: "ws-2", Email: "other@example.com", Role: "editor", InvitedByUserID: "user-1", TokenHash: hashInvitationToken(otherToken), ExpiresAt: now.Add(time.Hour), EmailDeliveryJobID: "email-job-2", CreatedAt: now},
	}
	for _, record := range seed {
		_, err := db.NewInsert().Model(record).Exec(ctx)
		require.NoError(t, err)
	}

	cases := []struct {
		name        string
		jobs        []models.Job
		extraRefs   []string
		wantPending int
		wantCleanup int
	}{
		{
			name:        "no unfinished jobs",
			wantPending: 0,
			wantCleanup: 0,
		},
		{
			name: "matched by job id",
			jobs: []models.Job{
				{ID: "email-job-1", Type: jobregistry.TypeNotificationEmail, Status: jobregistry.StatusPending, Payload: `{"note":"unrelated"}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 1,
			wantCleanup: 0,
		},
		{
			name: "matched by scope_id",
			jobs: []models.Job{
				{ID: "job-scope", Type: "publish_publication", ScopeID: "rend-1", Status: jobregistry.StatusProcessing, Payload: `{}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 1,
			wantCleanup: 0,
		},
		{
			name: "matched by deeply nested string in objects and arrays",
			jobs: []models.Job{
				{ID: "job-deep", Type: "analytics_sync", Status: jobregistry.StatusPending, Payload: `{"outer":{"items":[{"meta":["noop",{"target":"rseg-1"}]}]}}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 1,
			wantCleanup: 0,
		},
		{
			name: "matched by stored object keys (file_path basename, thumbnail_object_key, thumbnails map)",
			jobs: []models.Job{
				{ID: "job-key-file", Type: jobregistry.TypeStorageDelete, Status: jobregistry.StatusPending, Payload: `{"keys":["blob-main.jpg"]}`, RunAt: now, MaxAttempts: 3},
				{ID: "job-key-thumb", Type: jobregistry.TypeStorageDelete, Status: jobregistry.StatusPending, Payload: `{"keys":["thumb-direct.webp"]}`, RunAt: now, MaxAttempts: 3},
				{ID: "job-key-map", Type: jobregistry.TypeStorageDelete, Status: jobregistry.StatusPending, Payload: `{"keys":["thumb-map.webp"]}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 0,
			wantCleanup: 3,
		},
		{
			name: "matched by legacy encrypted invitation and ignores other workspace legacy invitation",
			jobs: []models.Job{
				{ID: legacyJobID, Type: jobregistry.TypeNotificationEmail, Status: jobregistry.StatusPending, Payload: string(legacyPayloadBytes), RunAt: now, MaxAttempts: 3},
				{ID: otherLegacyJobID, Type: jobregistry.TypeNotificationEmail, Status: jobregistry.StatusPending, Payload: string(otherLegacyPayloadBytes), RunAt: now, MaxAttempts: 3},
			},
			wantPending: 1,
			wantCleanup: 0,
		},
		{
			name: "job of another workspace does not match",
			jobs: []models.Job{
				{ID: "job-other-ws", Type: "publish_publication", ScopeID: "pub-2", Status: jobregistry.StatusPending, Payload: `{"workspace_id":"ws-2","media":"other-blob.jpg"}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 0,
			wantCleanup: 0,
		},
		{
			name: "numeric payload value and object key name equal to id do not match",
			jobs: []models.Job{
				{ID: "job-number", Type: "analytics_sync", Status: jobregistry.StatusPending, Payload: `{"publication_id":424242,"nested":[424242]}`, RunAt: now, MaxAttempts: 3},
				{ID: "job-key-name", Type: "analytics_sync", Status: jobregistry.StatusPending, Payload: `{"424242":"unrelated","rseg-1":{"ws-1":true,"blob-main.jpg":null}}`, RunAt: now, MaxAttempts: 3},
			},
			wantPending: 0,
			wantCleanup: 0,
		},
		{
			name: "future pending media cleanup is ignored",
			jobs: []models.Job{
				{ID: "job-future-cleanup", Type: jobregistry.TypeMediaCleanup, Status: jobregistry.StatusPending, Payload: `{"media_id":"media-1"}`, RunAt: now.Add(time.Hour), MaxAttempts: 3},
			},
			wantPending: 0,
			wantCleanup: 0,
		},
		{
			name: "due pending and processing media cleanup both count",
			jobs: []models.Job{
				{ID: "job-due-cleanup", Type: jobregistry.TypeMediaCleanup, Status: jobregistry.StatusPending, Payload: `{"media_id":"media-1"}`, RunAt: now.Add(-time.Minute), MaxAttempts: 3},
				{ID: "job-running-cleanup", Type: jobregistry.TypeMediaCleanup, Status: jobregistry.StatusProcessing, Payload: `{"media_id":"media-1"}`, RunAt: now.Add(time.Hour), MaxAttempts: 3},
			},
			wantPending: 0,
			wantCleanup: 2,
		},
		{
			name: "combined mix with extra reference and completed job ignored",
			jobs: []models.Job{
				{ID: "job-extra", Type: "billing_webhook", Status: jobregistry.StatusPending, Payload: `{"data":{"subscription":"sub-org-1"}}`, RunAt: now, MaxAttempts: 3},
				{ID: "job-completed", Type: "analytics_sync", Status: "completed", Payload: `{"workspace_id":"ws-1"}`, RunAt: now, MaxAttempts: 3},
				{ID: "job-storage-future", Type: jobregistry.TypeStorageDelete, Status: jobregistry.StatusPending, Payload: `{"keys":["blob-main.jpg"]}`, RunAt: now.Add(time.Hour), MaxAttempts: 3},
				{ID: "job-media-future", Type: jobregistry.TypeMediaCleanup, Status: jobregistry.StatusPending, Payload: `{"media_id":"media-1"}`, RunAt: now.Add(time.Hour), MaxAttempts: 3},
				{ID: "job-other", Type: "analytics_sync", Status: jobregistry.StatusPending, Payload: `{"workspace_id":"ws-2"}`, RunAt: now, MaxAttempts: 3},
			},
			extraRefs:   []string{"sub-org-1"},
			wantPending: 1,
			wantCleanup: 1,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := db.ExecContext(ctx, `DELETE FROM jobs`)
			require.NoError(t, err)
			for i := range tc.jobs {
				_, err := db.NewInsert().Model(&tc.jobs[i]).Exec(ctx)
				require.NoError(t, err)
			}

			got, err := InspectPendingWorkWithReferences(ctx, db, []string{"ws-1"}, tc.extraRefs, encryptor)
			require.NoError(t, err)
			require.Equal(t, tc.wantPending, got.Jobs, "pending jobs")
			require.Equal(t, tc.wantCleanup, got.CleanupJobs, "cleanup jobs")
		})
	}
}
