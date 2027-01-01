package identity

import (
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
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

func (o *organizationSSO) addDomain(t *testing.T, providerID, domain string, verified bool) {
	t.Helper()
	row := &models.IdentityProviderDomain{
		ID: "domain-" + domain, ProviderID: providerID, OrganizationID: o.workspace.OrganizationID,
		Domain: domain, VerificationHash: "hash", CreatedByUserID: o.user.ID, CreatedAt: time.Now().UTC(),
	}
	if verified {
		row.VerifiedAt = time.Now().UTC()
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
	started, err := service.Begin(t.Context(), BeginInput{ProviderID: organizationProviderID, Intent: models.OIDCIntentLogin})
	require.NoError(t, err)
	fake.configureAuthorization(started.AuthorizationURL)
	parsed, err := url.Parse(started.AuthorizationURL)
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
			_, err := o.db.NewInsert().Model(&models.IdentityProvider{
				ID: "second-provider", OrganizationID: o.workspace.OrganizationID, Source: "database",
				Issuer: "https://second.example", Name: "Second", ClientID: "second", IsActive: true,
			}).Exec(t.Context())
			require.NoError(t, err)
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

func TestDomainMovesToAnotherProviderUnverified(t *testing.T) {
	t.Parallel()
	sso := newOrganizationSSO(t)
	sso.addDomain(t, organizationProviderID, "company.example", true)
	_, err := sso.db.NewInsert().Model(&models.IdentityProvider{
		ID: "second-provider", OrganizationID: sso.workspace.OrganizationID, Source: "database",
		Issuer: "https://second.example", Name: "Second", ClientID: "second", IsActive: true,
	}).Exec(t.Context())
	require.NoError(t, err)

	_, err = sso.service.CreateDomain(t.Context(), sso.workspace.OrganizationID, organizationProviderID, "company.example", sso.user.ID)
	require.ErrorContains(t, err, "already added")
	_, err = sso.service.CreateDomain(t.Context(), sso.workspace.OrganizationID, "second-provider", "company.example", sso.user.ID)
	require.NoError(t, err)

	domains, err := sso.service.ListDomains(t.Context(), sso.workspace.OrganizationID)
	require.NoError(t, err)
	require.Len(t, domains, 1)
	require.Equal(t, "second-provider", domains[0].ProviderID)
	require.True(t, domains[0].VerifiedAt.IsZero())
}
