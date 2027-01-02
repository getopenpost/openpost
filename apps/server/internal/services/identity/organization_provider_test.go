package identity

import (
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/credentialguard"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const organizationProviderID = "policy-provider"

// organizationSSO is an organization whose administrator added their own
// sign-in provider, answered by a fake issuer.
type organizationSSO struct {
	policyTestFixture
	service *Service
	fake    *fakeOIDCIssuer
}

func newOrganizationSSO(t *testing.T) *organizationSSO {
	t.Helper()
	sso := &organizationSSO{policyTestFixture: newPolicyTestFixture(t), fake: newFakeOIDCIssuer(t)}
	sso.service = sso.newServer()
	sso.useIssuer(sso.service, sso.fake)
	_, err := sso.db.NewUpdate().Model((*models.IdentityProvider)(nil)).
		Set("issuer = ?", sso.fake.issuer()).
		Set("client_id = ?", sso.fake.audience).
		Set("jit_enabled = ?", true).
		Set("require_verified_email = ?", true).
		Where("id = ?", organizationProviderID).
		Exec(t.Context())
	require.NoError(t, err)
	return sso
}

// newServer is another server process on the same database.
func (o *organizationSSO) newServer() *Service {
	return NewService(o.db, testEncryptor(), Config{PublicURL: "https://openpost.example"})
}

func (o *organizationSSO) useIssuer(service *Service, fake *fakeOIDCIssuer) {
	service.mu.Lock()
	defer service.mu.Unlock()
	service.httpClients[organizationProviderID] = fake.server.Client()
}

func (o *organizationSSO) addProvider(t *testing.T, id string, changes ...func(*models.IdentityProvider)) {
	t.Helper()
	provider := &models.IdentityProvider{
		ID: id, OrganizationID: o.workspace.OrganizationID, Source: "database",
		Issuer: "https://" + id + ".example", Name: id, ClientID: id, IsActive: true,
	}
	for _, change := range changes {
		change(provider)
	}
	_, err := o.db.NewInsert().Model(provider).Exec(t.Context())
	require.NoError(t, err)
}

func (o *organizationSSO) addDomain(t *testing.T, providerID, domain string, verified bool, changes ...func(*models.IdentityProviderDomain)) {
	t.Helper()
	row := &models.IdentityProviderDomain{
		ID: "domain-" + domain, ProviderID: providerID, OrganizationID: o.workspace.OrganizationID,
		Domain: domain, VerificationHash: "hash", CreatedByUserID: o.user.ID, CreatedAt: time.Now().UTC(),
	}
	if verified {
		row.VerifiedAt = time.Now().UTC()
	}
	for _, change := range changes {
		change(row)
	}
	_, err := o.db.NewInsert().Model(row).Exec(t.Context())
	require.NoError(t, err)
}

func (o *organizationSSO) addPerson(t *testing.T, id, email, subject string) {
	t.Helper()
	now := time.Now().UTC()
	require.NoError(t, insertIdentityRows(t.Context(), o.db,
		&models.User{ID: id, Email: email, Username: id, CreatedAt: now},
		&models.UserIdentity{
			ID: "identity-" + id, ProviderID: organizationProviderID, Subject: subject, UserID: id,
			LinkedEmail: email, CreatedAt: now,
		},
	))
}

// saved is what the administrator submits to change the stored provider.
func (o *organizationSSO) saved(t *testing.T, change func(*models.IdentityProvider)) *models.IdentityProvider {
	t.Helper()
	var provider models.IdentityProvider
	require.NoError(t, o.db.NewSelect().Model(&provider).Where("id = ?", organizationProviderID).Scan(t.Context()))
	change(&provider)
	return &provider
}

func (o *organizationSSO) signIn(t *testing.T, service *Service, fake *fakeOIDCIssuer, subject, email string) (*Completion, error) {
	t.Helper()
	fake.mu.Lock()
	fake.subject, fake.email = subject, email
	fake.mu.Unlock()
	return o.complete(t, service, fake, BeginInput{ProviderID: organizationProviderID, Intent: models.OIDCIntentLogin})
}

func (o *organizationSSO) complete(t *testing.T, service *Service, fake *fakeOIDCIssuer, input BeginInput) (*Completion, error) {
	t.Helper()
	started, err := service.Begin(t.Context(), input)
	require.NoError(t, err)
	fake.configureAuthorization(started.AuthorizationURL.String())
	parsed, err := url.Parse(started.AuthorizationURL.String())
	require.NoError(t, err)
	return service.Complete(t.Context(), organizationProviderID, parsed.Query().Get("state"), "authorization-code", started.BrowserBinding)
}

func accountsWith(t *testing.T, db *bun.DB, email string) int64 {
	t.Helper()
	count, err := db.NewSelect().Model((*models.User)(nil)).Where("email = ?", email).Count(t.Context())
	require.NoError(t, err)
	return count
}

func TestOrganizationProviderCreatesNoAccountOutsideItsVerifiedDomains(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		email string
		setup func(*testing.T, *organizationSSO)
	}{
		"no domain": {"person@elsewhere.example", func(*testing.T, *organizationSSO) {}},
		"domain waiting for DNS": {"person@elsewhere.example", func(t *testing.T, o *organizationSSO) {
			o.addDomain(t, organizationProviderID, "elsewhere.example", false)
		}},
		"domain of another provider": {"person@elsewhere.example", func(t *testing.T, o *organizationSSO) {
			o.addProvider(t, "second-provider")
			o.addDomain(t, "second-provider", "elsewhere.example", true)
		}},
		"subdomain":                  {"person@mail.company.example", func(*testing.T, *organizationSSO) {}},
		"two addresses in one claim": {"person@elsewhere.example,x@company.example", func(*testing.T, *organizationSSO) {}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			sso := newOrganizationSSO(t)
			sso.addDomain(t, organizationProviderID, "company.example", true)
			tc.setup(t, sso)

			_, err := sso.signIn(t, sso.service, sso.fake, "subject-new", tc.email)

			require.Zero(t, accountsWith(t, sso.db, tc.email), "an account was created for an address the organization did not prove")
			require.ErrorIs(t, err, ErrEmailDomainNotVerified)
		})
	}
}

func TestOrganizationProviderCreatesAccountsForItsVerifiedDomain(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addDomain(t, organizationProviderID, "company.example", true)

	completion, err := sso.signIn(t, sso.service, sso.fake, "subject-ana", "ana@company.example")
	require.NoError(t, err)
	require.True(t, completion.NewUser)
	require.Equal(t, "ana@company.example", completion.User.Email)
	require.False(t, completion.User.EmailVerifiedAt.IsZero())

	// Some providers never say whether an address is verified. The person gets
	// their account, and the address stays unverified until something proves it.
	_, err = sso.db.NewUpdate().Model((*models.IdentityProvider)(nil)).
		Set("require_verified_email = ?", false).Where("id = ?", organizationProviderID).Exec(t.Context())
	require.NoError(t, err)
	sso.fake.mu.Lock()
	sso.fake.emailUnverified = true
	sso.fake.mu.Unlock()
	completion, err = sso.signIn(t, sso.service, sso.fake, "subject-rui", "rui@company.example")
	require.NoError(t, err)
	require.True(t, completion.User.EmailVerifiedAt.IsZero(), "an address nobody vouched for was marked verified")
}

// Someone who has an account is told to sign in and link the provider, also
// while registration is closed to new people.
func TestExistingAddressIsToldToLinkWhileRegistrationIsClosed(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addDomain(t, organizationProviderID, "company.example", true)
	sso.addPerson(t, "member", "member@company.example", "subject-member")
	sso.service.config.RegistrationsDisabled = true

	_, err := sso.signIn(t, sso.service, sso.fake, "subject-new", "member@company.example")
	require.ErrorIs(t, err, ErrEmailConflict)
	_, err = sso.signIn(t, sso.service, sso.fake, "subject-new", "new@company.example")
	require.ErrorIs(t, err, ErrRegistrationsClosed)
}

func TestLinkedPeopleKeepSigningInWithoutAVerifiedDomain(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addPerson(t, "linked", "linked@elsewhere.example", "subject-linked")

	completion, err := sso.signIn(t, sso.service, sso.fake, "subject-linked", "linked@elsewhere.example")
	require.NoError(t, err)
	require.Equal(t, "linked", completion.User.ID)
	require.True(t, completion.User.EmailVerifiedAt.IsZero())

	// Once the organization proves the domain, signing in proves the address.
	sso.addDomain(t, organizationProviderID, "elsewhere.example", true)
	completion, err = sso.signIn(t, sso.service, sso.fake, "subject-linked", "linked@elsewhere.example")
	require.NoError(t, err)
	require.False(t, completion.User.EmailVerifiedAt.IsZero())

	// The provider vouches for the address it named, not for a different one on the account.
	sso.addPerson(t, "other", "other@elsewhere.example", "subject-other")
	completion, err = sso.signIn(t, sso.service, sso.fake, "subject-other", "alias@elsewhere.example")
	require.NoError(t, err)
	require.Equal(t, "other@elsewhere.example", completion.User.Email)
	require.True(t, completion.User.EmailVerifiedAt.IsZero())
}

func TestIssuerStaysWhilePeopleAreLinked(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	replacement := newFakeOIDCIssuer(t)
	moved := func(provider *models.IdentityProvider) { provider.Issuer = replacement.issuer() }

	// Nobody signs in through it yet, so a mistyped issuer can be corrected.
	require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, moved)))
	require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, func(provider *models.IdentityProvider) {
		provider.Issuer = sso.fake.issuer()
	})))

	sso.addPerson(t, "linked", "linked@elsewhere.example", "subject-linked")
	err := sso.service.saveHostedProvider(t.Context(), sso.saved(t, moved))
	require.Equal(t, sso.fake.issuer(), sso.saved(t, func(*models.IdentityProvider) {}).Issuer, "the issuer changed under a linked person")
	require.ErrorIs(t, err, ErrIssuerInUse)
	// The administrator is told so before the new issuer is contacted.
	_, err = sso.service.UpsertProvider(t.Context(), ProviderUpsertInput{
		ID: organizationProviderID, OrganizationID: sso.workspace.OrganizationID, ActorUserID: sso.user.ID,
		Name: "Company", Issuer: "https://issuer.invalid", ClientID: "client",
	})
	require.ErrorIs(t, err, ErrIssuerInUse)

	require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, func(provider *models.IdentityProvider) {
		provider.ClientID = "rotated-client"
	})))
	require.Equal(t, "rotated-client", sso.saved(t, func(*models.IdentityProvider) {}).ClientID)
}

func TestSignInFromAnEarlierIssuerReachesNobody(t *testing.T) {
	t.Parallel()
	t.Run("the issuer changes during the sign-in", func(t *testing.T) {
		t.Parallel()
		sso := newOrganizationSSO(t)
		replacement := newFakeOIDCIssuer(t)
		sso.fake.beforeToken = func() {
			require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, func(provider *models.IdentityProvider) {
				provider.Issuer = replacement.issuer()
			})))
			sso.addPerson(t, "linked", "linked@elsewhere.example", "subject-linked")
		}
		_, err := sso.signIn(t, sso.service, sso.fake, "subject-linked", "linked@elsewhere.example")
		require.Error(t, err)
	})

	t.Run("another server remembers the earlier issuer", func(t *testing.T) {
		t.Parallel()
		sso := newOrganizationSSO(t)
		sso.addDomain(t, organizationProviderID, "company.example", true)
		replacement := newFakeOIDCIssuer(t)
		other := sso.newServer()
		sso.useIssuer(other, sso.fake)
		_, err := other.Begin(t.Context(), BeginInput{ProviderID: organizationProviderID, Intent: models.OIDCIntentLogin})
		require.NoError(t, err)

		require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, func(provider *models.IdentityProvider) {
			provider.Issuer = replacement.issuer()
		})))
		sso.useIssuer(other, replacement)
		completion, err := sso.signIn(t, other, replacement, "subject-ana", "ana@company.example")
		require.NoError(t, err)
		require.Equal(t, "ana@company.example", completion.User.Email)
	})
}

// An organization proves a domain once, for whichever of its providers uses it.
func TestDomainKeepsItsProofWithinTheOrganization(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addDomain(t, organizationProviderID, "company.example", true)
	sso.addDomain(t, organizationProviderID, "pending.example", false)
	sso.addProvider(t, "second-provider")
	move := func(domain string) *DomainCreateResult {
		t.Helper()
		result, err := sso.service.CreateDomain(t.Context(), sso.workspace.OrganizationID, "second-provider", domain, sso.user.ID)
		require.NoError(t, err)
		return result
	}

	_, err := sso.service.CreateDomain(t.Context(), sso.workspace.OrganizationID, organizationProviderID, "company.example", sso.user.ID)
	require.ErrorContains(t, err, "already added")

	moved := move("company.example")
	require.False(t, moved.Domain.VerifiedAt.IsZero(), "work sign-in stopped until DNS was checked again")
	require.Empty(t, moved.DNSValue, "nothing is left to add to DNS")
	require.True(t, move("pending.example").Domain.VerifiedAt.IsZero())

	domains, err := sso.service.ListDomains(t.Context(), sso.workspace.OrganizationID)
	require.NoError(t, err)
	require.Len(t, domains, 2)
	require.Equal(t, []string{"second-provider", "second-provider"}, []string{domains[0].ProviderID, domains[1].ProviderID})
	require.False(t, domains[0].VerifiedAt.IsZero())
	require.True(t, domains[1].VerifiedAt.IsZero())
}

// Another organization's proof says nothing about this one.
func TestDomainOfAnotherOrganizationStaysThere(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	_, err := sso.db.NewInsert().Model(&models.Organization{ID: "other", Name: "Other", CreatedByID: sso.user.ID}).Exec(t.Context())
	require.NoError(t, err)
	sso.addProvider(t, "other-provider", func(provider *models.IdentityProvider) { provider.OrganizationID = "other" })
	sso.addDomain(t, "other-provider", "company.example", true, func(domain *models.IdentityProviderDomain) { domain.OrganizationID = "other" })

	_, err = sso.service.CreateDomain(t.Context(), sso.workspace.OrganizationID, organizationProviderID, "company.example", sso.user.ID)
	require.ErrorContains(t, err, "already added")
	_, err = sso.signIn(t, sso.service, sso.fake, "subject-new", "person@company.example")
	require.ErrorIs(t, err, ErrEmailDomainNotVerified)
}

func TestLinkingStopsWhenTheIssuerChangesMeanwhile(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.fake.beforeToken = func() {
		require.NoError(t, sso.service.saveHostedProvider(t.Context(), sso.saved(t, func(provider *models.IdentityProvider) {
			provider.Issuer = "https://replacement.example"
		})))
	}
	now := time.Now().UTC()
	_, err := sso.db.NewInsert().Model(&models.UserSession{
		ID: "session", UserID: sso.user.ID, CreatedAt: now, LastUsedAt: now, ExpiresAt: now.Add(time.Hour),
	}).Exec(t.Context())
	require.NoError(t, err)
	_, err = sso.complete(t, sso.service, sso.fake, BeginInput{
		ProviderID: organizationProviderID, Intent: models.OIDCIntentLink, UserID: sso.user.ID, SessionID: "session",
	})
	linked, countErr := sso.db.NewSelect().Model((*models.UserIdentity)(nil)).Where("provider_id = ?", organizationProviderID).Count(t.Context())
	require.NoError(t, countErr)
	require.Zero(t, linked, "a person was linked under an issuer that never named them")
	require.ErrorIs(t, err, ErrInvalidAuthRequest)
}

// The domain is checked in the transaction that creates the account, so a
// change that is being committed counts.
func TestAccountWaitsForADomainThatIsMoving(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addDomain(t, organizationProviderID, "company.example", true)
	sso.addProvider(t, "second-provider")

	moving, err := sso.db.BeginTx(t.Context(), nil)
	require.NoError(t, err)
	defer func() { _ = moving.Rollback() }()
	require.NoError(t, organizationguard.LockOrganization(t.Context(), moving, sso.workspace.OrganizationID))
	_, err = moving.NewUpdate().Model((*models.IdentityProviderDomain)(nil)).
		Set("provider_id = ?", "second-provider").Where("domain = ?", "company.example").Exec(t.Context())
	require.NoError(t, err)

	done := make(chan error, 1)
	go func() {
		_, err := sso.signIn(t, sso.service, sso.fake, "subject-new", "person@company.example")
		done <- err
	}()
	waitForLock(t, sso.db, done)
	require.NoError(t, moving.Commit())
	require.ErrorIs(t, <-done, ErrEmailDomainNotVerified)
	require.Zero(t, accountsWith(t, sso.db, "person@company.example"))
}

// Linking takes the organization before the provider, like deleting the
// organization does, so neither can hold what the other is waiting for.
func TestLinkingLocksTheOrganizationFirst(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	deleting, err := sso.db.BeginTx(t.Context(), nil)
	require.NoError(t, err)
	defer func() { _ = deleting.Rollback() }()
	require.NoError(t, organizationguard.LockOrganization(t.Context(), deleting, sso.workspace.OrganizationID))

	done := make(chan error, 1)
	go func() {
		done <- sso.service.linkIdentity(t.Context(), *sso.saved(t, func(*models.IdentityProvider) {}), sso.user.ID, "",
			VerifiedIdentity{Issuer: sso.fake.issuer(), Subject: "subject", Email: "person@company.example"})
	}()
	waitForLock(t, sso.db, done)
	_, err = deleting.ExecContext(t.Context(), `SELECT 1 FROM identity_providers WHERE id = ? FOR UPDATE NOWAIT`, organizationProviderID)
	require.NoError(t, err, "linking holds the provider while it waits for the organization")
	require.NoError(t, deleting.Commit())
	require.NoError(t, <-done)
}

// A link that began in a browser cannot be finished once that browser was
// signed out, for example by a password reset.
func TestLinkingStopsWhenTheBrowserWasSignedOut(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	for _, session := range []models.UserSession{
		{ID: "signed-in", UserID: sso.user.ID, ExpiresAt: time.Now().Add(time.Hour)},
		{ID: "signed-out", UserID: sso.user.ID, ExpiresAt: time.Now().Add(time.Hour), RevokedAt: time.Now()},
	} {
		_, err := sso.db.NewInsert().Model(&session).Exec(t.Context())
		require.NoError(t, err)
	}
	provider := *sso.saved(t, func(*models.IdentityProvider) {})
	link := func(sessionID string) error {
		return sso.service.linkIdentity(t.Context(), provider, sso.user.ID, sessionID,
			VerifiedIdentity{Issuer: sso.fake.issuer(), Subject: "subject", Email: "person@company.example"})
	}
	require.ErrorIs(t, link("signed-out"), credentialguard.ErrAccessEnded)
	linked, err := sso.db.NewSelect().Model((*models.UserIdentity)(nil)).Where("user_id = ?", sso.user.ID).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, linked)
	require.NoError(t, link("signed-in"))
}

// waitForLock returns once the work behind done waits for a row another
// transaction holds.
func waitForLock(t *testing.T, db *bun.DB, done <-chan error) {
	t.Helper()
	require.Eventually(t, func() bool {
		if len(done) > 0 {
			t.Error("finished without waiting for the organization")
			return true
		}
		var waiting int
		err := db.NewRaw(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).
			Scan(t.Context(), &waiting)
		return err == nil && waiting > 0
	}, 20*time.Second, 5*time.Millisecond)
	if t.Failed() {
		t.FailNow()
	}
}
