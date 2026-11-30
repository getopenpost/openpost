package auditprojection

import (
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestListPagesAcrossSourcesWithEqualTimestampsWithoutSkipsOrDuplicates(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	tied := time.Date(2026, 3, 8, 7, 0, 0, 0, time.UTC)
	older := tied.Add(-time.Minute)
	insert := func(rows ...any) {
		for _, row := range rows {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
	}
	for index := range 4 {
		insert(&models.User{ID: fmt.Sprintf("user-%d", index), Email: fmt.Sprintf("user-%d@example.com", index), PasswordHash: "hash"})
	}
	insert(
		&models.Organization{ID: "org", Name: "Org"},
		&models.Organization{ID: "other-org", Name: "Other"},
		&models.Workspace{ID: "ws", OrganizationID: "org", Name: "Audit"},
		&models.Workspace{ID: "other-ws", OrganizationID: "other-org", Name: "Other"},
	)
	now := time.Now().UTC()
	for _, publication := range []struct{ id, workspaceID string }{{"post", "ws"}, {"other-post", "other-ws"}} {
		insert(&models.Publication{ID: publication.id, WorkspaceID: publication.workspaceID, CreatedByID: "user-0", SourceText: "Post", SourceContent: "Post", Status: models.PublicationStatusPublished, ScheduledAt: now, CreatedAt: now, UpdatedAt: now})
	}
	ids := []string{"b", "a-2", "a-10", "A"}
	// expected is newest first: time, then source, then id, descending bytes.
	sources := []string{"wl", "wa", "pl", "ol"}
	expected := make([]string, 0, len(sources)*len(ids)+1)
	for index, id := range ids {
		insert(
			&models.WorkspaceLifecycleAuditEvent{ID: "wl-" + id, OrganizationID: "org", WorkspaceID: "ws", WorkspaceName: "Audit", Action: "workspace.renamed", CreatedAt: tied},
			&models.WorkspaceAccessAuditEvent{ID: "wa-" + id, WorkspaceID: "ws", SubjectUserID: fmt.Sprintf("user-%d", index), Action: "member.added", Role: "editor", CreatedAt: tied},
			&models.OrganizationLifecycleAuditEvent{ID: "ol-" + id, OrganizationID: "org", OrganizationName: "Org", Action: "organization.renamed", CreatedAt: tied},
			&models.PublicationLifecycleEvent{ID: "pl-" + id, WorkspaceID: "ws", PublicationID: "post", Type: "publication.published", Status: "published", CreatedAt: tied},
		)
	}
	for _, source := range sources {
		for _, id := range ids {
			expected = append(expected, source+"-"+id)
		}
	}
	insert(
		&models.WorkspaceLifecycleAuditEvent{ID: "wl-old", OrganizationID: "org", WorkspaceID: "ws", WorkspaceName: "Audit", Action: "workspace.created", CreatedAt: older},
		// Other Organizations' evidence never enters this scope.
		&models.WorkspaceLifecycleAuditEvent{ID: "wl-foreign", OrganizationID: "other-org", WorkspaceID: "other-ws", WorkspaceName: "Other", Action: "workspace.created", CreatedAt: tied},
		&models.PublicationLifecycleEvent{ID: "pl-foreign", WorkspaceID: "other-ws", PublicationID: "other-post", Type: "publication.published", Status: "published", CreatedAt: tied},
	)
	expected = append(expected, "wl-old")

	service := NewService(db)
	for _, limit := range []int{1, 3, 5, 50} {
		t.Run(fmt.Sprintf("limit %d", limit), func(t *testing.T) {
			var seen []string
			query := Query{OrganizationID: "org", Limit: limit}
			for pages := 0; ; pages++ {
				require.Less(t, pages, 40, "pagination must terminate")
				page, err := service.List(ctx, query)
				require.NoError(t, err)
				for _, item := range page.Items {
					seen = append(seen, item.ID)
					require.Equal(t, "org", item.Resource.OrganizationID)
				}
				if page.NextCursor == nil {
					break
				}
				query.Cursor = page.NextCursor
			}
			require.Equal(t, expected, seen)
		})
	}

	page, err := service.List(ctx, Query{OrganizationID: "org", WorkspaceID: "ws", ResourceType: ResourcePublication, Limit: 2})
	require.NoError(t, err)
	require.Equal(t, []string{"pl-b", "pl-a-2"}, []string{page.Items[0].ID, page.Items[1].ID})
	require.Equal(t, "ws", page.Items[0].Resource.WorkspaceID)
}
