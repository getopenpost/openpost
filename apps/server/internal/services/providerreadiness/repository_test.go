package providerreadiness

import (
	"slices"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/uptrace/bun"
)

func TestRepositoryAuthorizationRequiresTheAccountsExactGrantOwner(t *testing.T) {
	t.Parallel()
	db := newProviderReadinessRepositoryTestDB(t)
	repository := NewRepository(db)
	now := time.Now().UTC()
	workspaces := []models.Workspace{
		{ID: "workspace-a", Name: "Workspace A"},
		{ID: "workspace-b", Name: "Workspace B"},
	}
	if _, err := db.NewInsert().Model(&workspaces).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	grant := &models.OAuthGrant{
		ID: "grant-1", WorkspaceID: "workspace-a", Provider: "x",
		AccessTokenEnc: []byte("encrypted"), GrantedScopes: "tweet.write",
		ValidationStatus: "valid", ValidatedAt: now.Add(-time.Minute),
	}
	if _, err := db.NewInsert().Model(grant).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	account := models.SocialAccount{
		ID: "account-1", WorkspaceID: "workspace-a", Platform: "x",
		OAuthGrantID: grant.ID, IsActive: true,
	}
	valid, err := repository.AuthorizationForAccount(t.Context(), account, now)
	if err != nil {
		t.Fatal(err)
	}
	if valid.State != AuthorizationStateValid {
		t.Fatalf("owning-workspace grant did not authorize account: %#v", valid)
	}
	if !slices.Contains(valid.GrantedScopes, "tweet.write") {
		t.Fatalf("authorization evidence lost the grant scopes: %#v", valid.GrantedScopes)
	}

	account.WorkspaceID = "workspace-b"
	evidence, err := repository.AuthorizationForAccount(t.Context(), account, now)
	if err != nil {
		t.Fatal(err)
	}
	if evidence.State != AuthorizationStateReconnectRequired {
		t.Fatalf("cross-workspace grant authorized account: %#v", evidence)
	}
}

func newProviderReadinessRepositoryTestDB(t *testing.T) *bun.DB {
	t.Helper()
	return testdb.New(t)
}

func TestRepositoryTelegramAuthorizationUsesVerifiedInstallation(t *testing.T) {
	t.Parallel()
	db := newProviderReadinessRepositoryTestDB(t)
	repository := NewRepository(db)
	now := time.Now().UTC().Truncate(time.Second)
	workspace := &models.Workspace{ID: "telegram-workspace", Name: "Telegram"}
	if _, err := db.NewInsert().Model(workspace).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	account := models.SocialAccount{ID: "telegram-account", WorkspaceID: workspace.ID, Platform: "telegram", AccountID: "-100123", Slug: "telegram-test", AccessTokenEnc: []byte{}, IsActive: true, CreatedAt: now}
	if _, err := db.NewInsert().Model(&account).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	connection := &models.TelegramConnection{SocialAccountID: account.ID, WorkspaceID: workspace.ID, ChatID: account.AccountID, ChatType: "channel", InstalledAt: now, CoverageStartedAt: now, CoverageKind: "since_installation", PermissionsVerifiedAt: now, CreatedAt: now}
	if _, err := db.NewInsert().Model(connection).Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		account models.SocialAccount
		want    AuthorizationState
	}{
		{"verified installation without OAuth", account, AuthorizationStateValid},
		{"different workspace", func() models.SocialAccount { a := account; a.WorkspaceID = "other"; return a }(), AuthorizationStateReconnectRequired},
		{"different chat", func() models.SocialAccount { a := account; a.AccountID = "-100456"; return a }(), AuthorizationStateReconnectRequired},
		{"missing installation", func() models.SocialAccount { a := account; a.ID = "missing"; return a }(), AuthorizationStateReconnectRequired},
		{"inactive account", func() models.SocialAccount { a := account; a.IsActive = false; return a }(), AuthorizationStateReconnectRequired},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			evidence, err := repository.AuthorizationForAccount(t.Context(), tt.account, now)
			if err != nil {
				t.Fatal(err)
			}
			if evidence.State != tt.want {
				t.Fatalf("authorization = %s, want %s", evidence.State, tt.want)
			}
		})
	}
	connection.PermissionsVerifiedAt = time.Time{}
	if _, err := db.NewUpdate().Model(connection).Column("permissions_verified_at").WherePK().Exec(t.Context()); err != nil {
		t.Fatal(err)
	}
	evidence, err := repository.AuthorizationForAccount(t.Context(), account, now)
	if err != nil {
		t.Fatal(err)
	}
	if evidence.State != AuthorizationStateReconnectRequired {
		t.Fatalf("unverified installation authorized: %#v", evidence)
	}
}

func TestRequestScopedLedgerReadsMatchSingleReads(t *testing.T) {
	t.Parallel()
	db := newProviderReadinessRepositoryTestDB(t)
	repository := NewRepository(db)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	appFP := "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	reviews := []ApprovalReview{
		{
			ID: "rev-old", Provider: "x", AppFingerprint: appFP, ProviderEnvironment: ProviderEnvironmentProduction,
			Evidence:    ApprovalEvidence{State: ApprovalStatePending, Tier: "standard", SourceURL: "https://example.com/1", ReviewedAt: now.Add(-2 * time.Hour), ExpiresAt: now.Add(24 * time.Hour)},
			OperatorRef: "operator-1", CreatedAt: now.Add(-2 * time.Hour),
		},
		{
			ID: "rev-new", Provider: "x", AppFingerprint: appFP, ProviderEnvironment: ProviderEnvironmentProduction,
			Evidence:    ApprovalEvidence{State: ApprovalStateApproved, Tier: "standard", SourceURL: "https://example.com/2", ReviewedAt: now.Add(-1 * time.Hour), ExpiresAt: now.Add(24 * time.Hour)},
			OperatorRef: "operator-1", CreatedAt: now.Add(-1 * time.Hour),
		},
	}
	for _, review := range reviews {
		if err := repository.AppendApprovalReview(ctx, review); err != nil {
			t.Fatal(err)
		}
	}
	events := []RuntimeControlEvent{
		{
			ID:          "ctrl-1",
			Selector:    RuntimeControlSelector{Provider: "x"},
			Control:     RuntimeControl{State: RuntimeControlStateDegraded, ReasonCode: "rate_limit"},
			StartsAt:    now.Add(-time.Hour),
			OperatorRef: "operator-1",
			CreatedAt:   now.Add(-time.Hour),
		},
		{
			ID:          "ctrl-2",
			Selector:    RuntimeControlSelector{Provider: "x", Operation: OperationPublishImmediate},
			Control:     RuntimeControl{State: RuntimeControlStateDisabled, ReasonCode: "incident"},
			StartsAt:    now.Add(-30 * time.Minute),
			OperatorRef: "operator-1",
			CreatedAt:   now.Add(-30 * time.Minute),
		},
	}
	for _, event := range events {
		if err := repository.AppendRuntimeControl(ctx, event); err != nil {
			t.Fatal(err)
		}
	}

	service := NewService(repository, ServiceOptions{Now: func() time.Time { return now }})
	scoped := service.RequestScoped()
	for _, op := range []Operation{OperationConnect, OperationPublishImmediate, OperationPublishScheduled} {
		subject := Subject{
			Provider: "x", AppFingerprint: appFP, DeploymentEnvironment: DeploymentEnvironmentLocal,
			ProviderEnvironment: ProviderEnvironmentProduction, Operation: op, PolicyMode: "default",
		}
		wantApproval, wantApprovalErr := service.approvalFor(ctx, subject)
		gotApproval, gotApprovalErr := scoped.approvalFor(ctx, subject)
		if (wantApprovalErr != nil) != (gotApprovalErr != nil) || (wantApproval != nil && (gotApproval == nil || gotApproval.ID != wantApproval.ID)) {
			t.Fatalf("op=%s approval got=(%#v,%v) want=(%#v,%v)", op, gotApproval, gotApprovalErr, wantApproval, wantApprovalErr)
		}
		wantCtrl, wantCtrlErr := service.controlFor(ctx, subject, now)
		gotCtrl, gotCtrlErr := scoped.controlFor(ctx, subject, now)
		if (wantCtrlErr != nil) != (gotCtrlErr != nil) || gotCtrl != wantCtrl {
			t.Fatalf("op=%s control got=(%#v,%v) want=(%#v,%v)", op, gotCtrl, gotCtrlErr, wantCtrl, wantCtrlErr)
		}
	}
}
