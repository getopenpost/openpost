package messaging

import (
	"context"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func messagingBackendFixture(t *testing.T, backend string) (*Service, *bun.DB, models.SocialAccount, Actor) {
	t.Helper()
	if backend == "sqlite" {
		return messagingFixture(t)
	}
	db := testdb.New(t)
	account := models.SocialAccount{ID: "account", WorkspaceID: "workspace", Platform: "bluesky", AccountID: "did:plc:self", Slug: "self", AccessTokenEnc: []byte("token"), IsActive: true}
	for _, row := range []any{
		&models.User{ID: "user", Email: "messaging@example.test", PasswordHash: "hash"},
		&models.Organization{ID: "org", Name: "Org", CreatedByID: "user"},
		&models.Workspace{ID: "workspace", Name: "Workspace", OrganizationID: "org"},
		&models.WorkspaceMember{WorkspaceID: "workspace", UserID: "user", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&account,
		&models.Conversation{ID: "conversation", WorkspaceID: "workspace", SocialAccountID: "account", Platform: "bluesky", RemoteConversationID: "remote-thread"},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	s := NewService(db, testToken{}, nil)
	s.SetFeatureGate(testGate{})
	return s, db, account, Actor{UserID: "user"}
}

type historyTestProvider struct {
	testProvider
	page        platform.FetchMessageHistoryResult
	beforeFetch func()
}

func (p historyTestProvider) FetchMessageHistory(context.Context, string, platform.FetchMessageHistoryRequest) (platform.FetchMessageHistoryResult, error) {
	if p.beforeFetch != nil {
		p.beforeFetch()
	}
	return p.page, nil
}
