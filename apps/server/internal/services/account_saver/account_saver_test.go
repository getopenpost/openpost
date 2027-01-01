package account_saver

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func accountSaverActor(userID string) workspaceaccess.ActorFacts {
	return workspaceaccess.ActorFacts{UserID: userID}
}

// createTestDB creates a PostgreSQL database for testing.
func createTestDB(t *testing.T) *bun.DB {
	return testdb.New(t)
}

func seedWorkspaceMember(t *testing.T, db *bun.DB, workspaceID, userID string) {
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.User{ID: userID, Email: userID + "@example.test"}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "organization-" + workspaceID, Name: workspaceID, CreatedAt: now, UpdatedAt: now}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: workspaceID, OrganizationID: "organization-" + workspaceID, Name: workspaceID, CreatedAt: now}).On("CONFLICT DO NOTHING").Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{
		WorkspaceID: workspaceID,
		UserID:      userID,
		Role:        "admin",
	}).Exec(context.Background())
	require.NoError(t, err)
}

// identityFixture is a network that answers with one account, so tests get
// identities the same way a real connection does.
type identityFixture struct {
	platform.Adapter
	account, instance string
}

func (f identityFixture) InstanceURL() string { return f.instance }
func (f identityFixture) GetProfile(context.Context, string) (*platform.UserProfile, error) {
	return &platform.UserProfile{ID: f.account}, nil
}
func (f identityFixture) ListAccountSelections(context.Context, *platform.TokenResult) ([]platform.AccountSelectionOption, error) {
	return nil, nil
}
func (f identityFixture) SelectAccount(context.Context, *platform.TokenResult, string) (*platform.SelectedAccount, error) {
	return &platform.SelectedAccount{AccountID: f.account}, nil
}

func verifiedIdentity(t *testing.T, provider, account string) platform.Identity {
	t.Helper()
	identity, _, err := platform.VerifyProfile(t.Context(), provider, identityFixture{account: account}, &platform.TokenResult{AccessToken: "token"})
	require.NoError(t, err)
	return identity
}

func selectedIdentity(t *testing.T, provider, account string, token *platform.TokenResult) platform.Identity {
	t.Helper()
	selection := strings.TrimPrefix(account, "urn:li:")
	identity, _, err := platform.VerifySelection(t.Context(), provider, identityFixture{account: account}, token,
		[]platform.AccountSelectionOption{{ID: selection}}, selection)
	require.NoError(t, err)
	return identity
}

func loadAccountGrant(t *testing.T, db *bun.DB, account *models.SocialAccount) models.OAuthGrant {
	t.Helper()
	require.NotEmpty(t, account.OAuthGrantID)
	var grant models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&grant).Where("id = ?", account.OAuthGrantID).Scan(context.Background()))
	return grant
}

func TestSaveAccountsFromInputsKeepsDestinationsDistinctFromGrantSubject(t *testing.T) {
	for _, tc := range []struct {
		provider, firstID, secondID, scope    string
		firstCapabilities, secondCapabilities map[string]string
	}{
		{"linkedin", "urn:li:person:member-1", "urn:li:organization:42", "w_member_social w_organization_social", map[string]string{"linkedin_account_type": "person"}, map[string]string{"linkedin_account_type": "organization"}},
		{"facebook", "page-1", "page-2", "pages_show_list pages_manage_posts", nil, nil},
		{"youtube", "channel-1", "channel-2", "https://www.googleapis.com/auth/youtube.upload", nil, nil},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			db := createTestDB(t)
			encryptor := crypto.NewTokenEncryptor("test-secret-key-for-testing-only")
			saver := NewAccountSaver(db, encryptor)
			ctx := context.Background()
			seedWorkspaceMember(t, db, "workspace-1", "user-1")
			token := &platform.TokenResult{
				AccessToken: "member-token",
				Extra:       map[string]string{"user_id": "member-1", "scope": tc.scope},
			}

			accounts, err := saver.SaveAccountsFromInputs(ctx, []SaveAccountInput{
				{
					Actor: accountSaverActor("user-1"), UserID: "user-1", WorkspaceID: "workspace-1", Identity: selectedIdentity(t, tc.provider, tc.firstID, token),
					AccountUsername: "Ada", Token: token,
					CapabilityState: tc.firstCapabilities,
				},
				{
					Actor: accountSaverActor("user-1"), UserID: "user-1", WorkspaceID: "workspace-1", Identity: selectedIdentity(t, tc.provider, tc.secondID, token),
					AccountUsername: "OpenPost", Token: token,
					CapabilityState: tc.secondCapabilities,
				},
			})
			require.NoError(t, err)
			require.Len(t, accounts, 2)
			require.Equal(t, tc.firstID, accounts[0].AccountID)
			require.Equal(t, tc.secondID, accounts[1].AccountID)
			require.NotEqual(t, accounts[0].Slug, accounts[1].Slug)

			var stored []models.SocialAccount
			require.NoError(t, db.NewSelect().Model(&stored).Order("created_at ASC").Scan(ctx))
			require.Len(t, stored, 2)
			require.Equal(t, stored[0].OAuthGrantID, stored[1].OAuthGrantID)
			grant := loadAccountGrant(t, db, &stored[0])
			require.Equal(t, "member-1", grant.ProviderSubject)
			decrypted, decryptErr := encryptor.Decrypt(grant.AccessTokenEnc)
			require.NoError(t, decryptErr)
			require.Equal(t, "member-token", decrypted)
		})
	}
}

func TestClientConnectionPersistsGrantAndRejectsRevokedMembership(t *testing.T) {
	db := createTestDB(t)
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-secret-key-for-testing-only"))
	seedWorkspaceMember(t, db, "workspace-client", "client")
	_, err := db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleApprover).Where("workspace_id = ? AND user_id = ?", "workspace-client", "client").Exec(t.Context())
	require.NoError(t, err)
	input := SaveAccountInput{Actor: accountSaverActor("client"), UserID: "client", WorkspaceID: "workspace-client", Identity: verifiedIdentity(t, "linkedin", "urn:li:person:client"), AccountUsername: "Client", Token: &platform.TokenResult{AccessToken: "client-token", Extra: map[string]string{"user_id": "client", "scope": "w_member_social"}}}
	account, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.NotEmpty(t, loadAccountGrant(t, db, account).ID)
	_, err = db.NewUpdate().Model((*models.WorkspaceMember)(nil)).Set("role = ?", models.WorkspaceRoleViewer).Where("workspace_id = ? AND user_id = ?", "workspace-client", "client").Exec(t.Context())
	require.NoError(t, err)
	_, err = saver.SaveAccountFromInput(t.Context(), input)
	require.Error(t, err)
}

// TestSaveAccount_Mastodon tests saving a Mastodon account.

// TestSaveAccount_Threads tests that Threads user ID is extracted from token extra.

// TestSaveAccount_EncryptionError tests handling of encryption failures.

// TestSaveAccount_DatabaseError tests handling of database failures.

// The account-save boundary covers single connections and multi-destination OAuth.
func TestAccountPhotosSurviveReconnectAndFailedDownloads(t *testing.T) {
	db := createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-secret-key-for-testing-only"))
	cache := &avatarCacheStub{url: "/avatars/avatar_account_first.jpg"}
	saver.SetAvatarCache(cache)
	input := SaveAccountInput{Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "facebook", "page"), AccountUsername: "Page", AccountAvatarURL: "https://cdn.example/photo?signature=temporary", Token: &platform.TokenResult{AccessToken: "token"}}
	account, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, cache.url, account.AccountAvatarURL)
	var stored models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", account.ID).Scan(t.Context()))
	require.Equal(t, cache.url, stored.AccountAvatarURL)
	require.Empty(t, cache.deleted)

	// Download failures do not break connection or overwrite an existing photo.
	cache.err = errors.New("provider unavailable")
	reconnected, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, account.ID, reconnected.ID)
	require.Equal(t, account.AccountAvatarURL, reconnected.AccountAvatarURL)
	require.Empty(t, cache.deleted)
	input.Identity = verifiedIdentity(t, "facebook", "new-page")
	withoutPhoto, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.Empty(t, withoutPhoto.AccountAvatarURL, "never persist a temporary URL when caching fails")

	// A successful replacement retires the previous stored object after commit.
	cache.err = nil
	cache.url = "/avatars/avatar_account_replaced.jpg"
	input.Identity = verifiedIdentity(t, "facebook", "page")
	replacement, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, cache.url, replacement.AccountAvatarURL)
	require.Equal(t, []string{account.AccountAvatarURL}, cache.deleted)

	// Providers that omit a picture preserve the last saved version.
	input.AccountAvatarURL = ""
	unchanged, err := saver.SaveAccountFromInput(t.Context(), input)
	require.NoError(t, err)
	require.Equal(t, replacement.AccountAvatarURL, unchanged.AccountAvatarURL)
}

type avatarCacheStub struct {
	url     string
	err     error
	deleted []string
}

func (c *avatarCacheStub) CacheAvatar(context.Context, string, string, string) (string, error) {
	return c.url, c.err
}
func (c *avatarCacheStub) Delete(_ context.Context, url string) error {
	c.deleted = append(c.deleted, url)
	return nil
}

func TestNativeReconnectDoesNotClaimPublishingAccount(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	_, err := db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('connection','ws','zernio','u','w')")
	require.NoError(t, err)
	bound := models.SocialAccount{
		ID: "bound", WorkspaceID: "ws", Platform: "instagram", AccountID: "ig", Slug: "instagram-ada", IsActive: true,
		PublishingBackend: models.PublishingBackendZernio, PublishingConnectionID: "connection", BackendAccountID: "destination", AccessTokenEnc: []byte{},
	}
	_, err = db.NewInsert().Model(&bound).Exec(ctx)
	require.NoError(t, err)
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	input := SaveAccountInput{Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "instagram", "ig"), AccountUsername: "ada", Token: &platform.TokenResult{AccessToken: "native-token"}}
	native, err := saver.SaveAccountFromInput(ctx, input)
	require.NoError(t, err)
	require.NotEqual(t, bound.ID, native.ID)
	require.NotEqual(t, bound.Slug, native.Slug)
	require.Empty(t, native.PublishingConnectionID)
	require.NotEmpty(t, native.OAuthGrantID)
	again, err := saver.SaveAccountFromInput(ctx, input)
	require.NoError(t, err)
	require.Equal(t, native.ID, again.ID)
}

func TestAccountHeldThroughAnotherServerIsNotReplaced(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	held := models.SocialAccount{
		ID: "held", WorkspaceID: "ws", Platform: "threads", AccountID: "ada", Slug: "threads-ada",
		InstanceURL: "https://elsewhere.example", OAuthGrantID: "", AccessTokenEnc: []byte{}, IsActive: true,
	}
	_, err := db.NewInsert().Model(&held).Exec(ctx)
	require.NoError(t, err)
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	input := SaveAccountInput{Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "threads", "ada"), Token: &platform.TokenResult{AccessToken: "token"}}
	_, err = saver.SaveAccountFromInput(ctx, input)
	require.ErrorIs(t, err, ErrAccountOnAnotherServer)

	input.Identity = platform.Identity{}
	_, err = saver.SaveAccountFromInput(ctx, input)
	require.ErrorContains(t, err, "verified provider identity")

	var stored []models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&stored).Scan(ctx))
	require.Len(t, stored, 1)
	require.Equal(t, "https://elsewhere.example", stored[0].InstanceURL)
	require.Empty(t, stored[0].OAuthGrantID)
	grants, err := db.NewSelect().Model((*models.OAuthGrant)(nil)).Count(ctx)
	require.NoError(t, err)
	require.Zero(t, grants)
}

// A server typed with other casing or its default port is still the same server.
func TestReconnectFindsAnAccountStoredUnderAnotherSpelling(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	connect := func(server string) *models.SocialAccount {
		identity, _, err := platform.VerifyProfile(ctx, "lemmy", identityFixture{account: "42", instance: server}, &platform.TokenResult{AccessToken: "token"})
		require.NoError(t, err)
		account, err := saver.SaveAccountFromInput(ctx, SaveAccountInput{
			Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: identity, AccountUsername: "ada",
			Token: &platform.TokenResult{AccessToken: "token"}, Grant: AuthorizationGrantInput{ProviderProjectID: server},
		})
		require.NoError(t, err)
		return account
	}
	first := connect("https://lemmy.example")
	const stored = "https://Lemmy.Example:443"
	_, err := db.ExecContext(ctx, "UPDATE social_accounts SET instance_url = ?", stored)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "UPDATE oauth_grants SET instance_url = ?, provider_project_id = ?", stored, stored)
	require.NoError(t, err)

	again := connect("https://lemmy.example")
	require.Equal(t, first.ID, again.ID)
	require.Equal(t, first.OAuthGrantID, again.OAuthGrantID)
	require.Equal(t, stored, again.InstanceURL, "saved posts name the destination by the stored server")
	require.NotEqual(t, first.ID, connect("https://other.example").ID)
}

// Credentials from another provider app get their own grant. The stored one may
// still serve other accounts.
func TestAnotherProviderAppDoesNotReplaceAGrant(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	connect := func(app, refreshToken string) models.OAuthGrant {
		account, err := saver.SaveAccountFromInput(ctx, SaveAccountInput{
			Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "threads", "ada"), AccountUsername: "ada",
			Token: &platform.TokenResult{AccessToken: "token", RefreshToken: refreshToken}, Grant: AuthorizationGrantInput{ProviderProjectID: app},
		})
		require.NoError(t, err)
		return loadAccountGrant(t, db, account)
	}
	first := connect("app-1", "refresh")
	second := connect("app-2", "")
	require.NotEqual(t, first.ID, second.ID)
	require.Empty(t, second.RefreshTokenEnc, "a refresh token belongs to the app it was issued to")
	require.Equal(t, second.ID, connect("app-2", "").ID)
	var kept models.OAuthGrant
	require.NoError(t, db.NewSelect().Model(&kept).Where("id = ?", first.ID).Scan(ctx))
	require.Equal(t, first, kept)
}

func storedFeatures(t *testing.T, db *bun.DB, accountID string) map[string]bool {
	t.Helper()
	var rows []models.AccountFeature
	require.NoError(t, db.NewSelect().Model(&rows).Where("social_account_id = ?", accountID).Scan(t.Context()))
	out := map[string]bool{}
	for _, row := range rows {
		out[row.Feature] = row.Enabled
	}
	return out
}

func TestNewAccountsStartWithAnalyticsAndInbox(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	input := SaveAccountInput{Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "instagram", "ig"), AccountUsername: "ada", Token: &platform.TokenResult{AccessToken: "token"}}
	account, err := saver.SaveAccountFromInput(ctx, input)
	require.NoError(t, err)
	require.Equal(t, map[string]bool{"analytics": true, "engagement": true}, storedFeatures(t, db, account.ID), "direct messages stay opt-in")

	// A reconnect keeps the owner's later choices.
	_, err = db.NewUpdate().Model((*models.AccountFeature)(nil)).Set("enabled = false").Where("social_account_id = ? AND feature = 'analytics'", account.ID).Exec(ctx)
	require.NoError(t, err)
	_, err = saver.SaveAccountFromInput(ctx, input)
	require.NoError(t, err)
	require.Equal(t, map[string]bool{"analytics": false, "engagement": true}, storedFeatures(t, db, account.ID))

	// Direct X reads spend the workspace's paid X budget.
	x, err := saver.SaveAccountFromInput(ctx, SaveAccountInput{Actor: accountSaverActor("user"), UserID: "user", WorkspaceID: "ws", Identity: verifiedIdentity(t, "x", "x-user"), AccountUsername: "ada", Token: &platform.TokenResult{AccessToken: "token"}})
	require.NoError(t, err)
	require.Empty(t, storedFeatures(t, db, x.ID))
	var jobs []string
	require.NoError(t, db.NewRaw(`SELECT payload::jsonb->>'account_id' FROM jobs WHERE type='analytics_external_sync' AND (payload::jsonb->>'on_connect')::boolean`).Scan(ctx, &jobs))
	require.Equal(t, []string{account.ID}, jobs)
}

func TestNewPublishingAccountsStartWithAnalyticsAndInbox(t *testing.T) {
	ctx, db := t.Context(), createTestDB(t)
	seedWorkspaceMember(t, db, "ws", "user")
	_, err := db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('connection','ws','zernio','u','w')")
	require.NoError(t, err)
	saver := NewAccountSaver(db, crypto.NewTokenEncryptor("test-master-key"))
	accounts := []*models.SocialAccount{
		{WorkspaceID: "ws", Platform: "x", AccountID: "x-user", AccountUsername: "ada", PublishingBackend: models.PublishingBackendZernio, PublishingConnectionID: "connection", BackendAccountID: "zx"},
		{WorkspaceID: "ws", Platform: "threads", AccountID: "th-user", AccountUsername: "ada", PublishingBackend: models.PublishingBackendZernio, PublishingConnectionID: "connection", BackendAccountID: "zt"},
	}
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return saver.SavePublishingAccounts(ctx, tx, accountSaverActor("user"), "ws", accounts)
	}))
	for _, account := range accounts {
		require.Equal(t, map[string]bool{"analytics": true, "engagement": true}, storedFeatures(t, db, account.ID), account.Platform)
	}
}
