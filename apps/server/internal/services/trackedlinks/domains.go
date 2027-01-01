package trackedlinks

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

const (
	// ProbePathPrefix is followed by a domain claim ID. The public resolver
	// answers it with ProbeResponse, for pending claims too, so verification
	// proves the hostname reaches this installation over valid HTTPS.
	ProbePathPrefix    = "/.well-known/openpost-link/"
	challengeRecord    = "_openpost."
	verificationBudget = 15 * time.Second
	sharedDomainID     = "shared"
)

// domainVerifier performs the network checks for one claim.
type domainVerifier interface {
	LookupTXT(ctx context.Context, name string) ([]string, error)
	LookupCNAME(ctx context.Context, name string) (string, error)
	FetchProbe(ctx context.Context, url string) (string, error)
}

type networkVerifier struct {
	*net.Resolver
	client *http.Client
}

func newNetworkVerifier() networkVerifier {
	client := netguard.NewHTTPClient(8*time.Second, netguard.URLPolicy{Label: "link domain", AllowedSchemes: []string{"https"}})
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return networkVerifier{Resolver: net.DefaultResolver, client: client}
}

func (v networkVerifier) FetchProbe(ctx context.Context, url string) (string, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	response, err := v.client.Do(request)
	if err != nil {
		return "", err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return "", fmt.Errorf("probe returned status %d", response.StatusCode)
	}
	body, err := bounded.Prefix(response.Body, 256)
	return strings.TrimSpace(string(body)), err
}

func probeToken(domain models.TrackedLinkDomain) string {
	sum := sha256.Sum256([]byte("openpost link probe\n" + domain.ID + "\n" + domain.Hostname + "\n" + domain.Challenge))
	return hex.EncodeToString(sum[:])
}

// ProbeResponse returns the plain-text body for a verification probe. It is
// false when the path is not a probe or the claim is not for this hostname.
func ProbeResponse(ctx context.Context, db bun.IDB, hostname, path string) (string, bool, error) {
	id, found := strings.CutPrefix(path, ProbePathPrefix)
	hostname, err := normalizeHost(hostname)
	if !found || id == "" || err != nil {
		return "", false, nil
	}
	var domain models.TrackedLinkDomain
	err = db.NewSelect().Model(&domain).Where("id = ? AND hostname = ? AND status <> ?", id, hostname, models.LinkDomainDisabled).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("read link domain claim: %w", err)
	}
	return probeToken(domain), true, nil
}

func viewDomain(row models.TrackedLinkDomain, administer bool) LinkDomain {
	domain := LinkDomain{ID: row.ID, Hostname: row.Hostname, Status: row.Status}
	if administer && row.Status != models.LinkDomainDisabled {
		domain.Challenge = row.Challenge
	}
	return domain
}

func (s *Service) sharedDomain() LinkDomain {
	return LinkDomain{ID: sharedDomainID, Hostname: s.cfg.SharedHost, Status: models.LinkDomainActive, Shared: true}
}

func (s *Service) domains(ctx context.Context, workspaceID string, administer bool) ([]LinkDomain, string, error) {
	rows, err := workspaceDomains(ctx, s.db, workspaceID)
	if err != nil {
		return nil, "", err
	}
	domains := []LinkDomain{}
	if s.cfg.SharedHost != "" && !s.cfg.StopSharedIssuance {
		domains = append(domains, s.sharedDomain())
	}
	for _, row := range rows {
		domains = append(domains, viewDomain(row, administer))
	}
	return domains, s.defaultHostname(rows), nil
}

func workspaceDomains(ctx context.Context, db bun.IDB, workspaceID string) ([]models.TrackedLinkDomain, error) {
	rows := []models.TrackedLinkDomain{}
	if err := db.NewSelect().Model(&rows).Where("workspace_id = ?", workspaceID).Order("created_at", "id").Scan(ctx); err != nil {
		return nil, fmt.Errorf("list link domains: %w", err)
	}
	return rows, nil
}

// defaultHostname never falls back from a chosen domain that stopped working:
// new links must not switch brands without a decision.
func (s *Service) defaultHostname(rows []models.TrackedLinkDomain) string {
	for _, row := range rows {
		if row.IsDefault {
			if row.Status == models.LinkDomainActive {
				return row.Hostname
			}
			return ""
		}
	}
	if s.cfg.StopSharedIssuance {
		return ""
	}
	return s.cfg.SharedHost
}

// creationDomain resolves the hostname for a new link and holds a branded
// domain active until the batch commits.
func (s *Service) creationDomain(ctx context.Context, db bun.IDB, workspaceID, requested string) (hostname string, shared bool, err error) {
	if hostname, err = normalizeHost(requested); err != nil {
		return "", false, invalid("Choose one of this workspace's domains")
	}
	if hostname == "" {
		rows, err := workspaceDomains(ctx, db, workspaceID)
		if err != nil {
			return "", false, err
		}
		if hostname = s.defaultHostname(rows); hostname == "" {
			return "", false, conflict("Choose an active domain for this link")
		}
	}
	if hostname == s.cfg.SharedHost {
		if s.cfg.StopSharedIssuance {
			return "", false, conflict("The shared domain is unavailable for new links")
		}
		return hostname, true, nil
	}
	if s.cfg.CNAME == "" {
		return "", false, conflict("Branded links are currently unavailable")
	}
	var domain models.TrackedLinkDomain
	err = db.NewSelect().Model(&domain).Where("workspace_id = ? AND hostname = ? AND status = ?", workspaceID, hostname, models.LinkDomainActive).For("SHARE").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, conflict(hostname + " is not an active domain in this workspace")
	}
	if err != nil {
		return "", false, fmt.Errorf("read link domain: %w", err)
	}
	return hostname, false, nil
}

// ManageDomain runs one admin action. Callers must authorize administer access.
func (s *Service) ManageDomain(ctx context.Context, workspaceID, userID, action, rawHostname string) (LinkDomain, error) {
	hostname, err := normalizeHost(rawHostname)
	if err != nil || hostname == "" {
		return LinkDomain{}, invalid("Enter a subdomain such as go.example.com")
	}
	if action == "add" || action == "verify" {
		if err := s.canIssue(ctx, workspaceID, userID); err != nil {
			return LinkDomain{}, err
		}
	}
	if hostname == s.cfg.SharedHost && action == "default" && !s.cfg.StopSharedIssuance {
		err := organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, db bun.IDB) error {
			return s.clearDefault(ctx, db, workspaceID)
		})
		return s.sharedDomain(), err
	}
	if action == "verify" {
		return s.verifyDomain(ctx, workspaceID, hostname)
	}
	var domain models.TrackedLinkDomain
	err = organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, db bun.IDB) error {
		var err error
		switch action {
		case "add":
			domain, err = s.addDomain(ctx, db, workspaceID, userID, rawHostname)
		case "default":
			domain, err = s.setDefault(ctx, db, workspaceID, hostname)
		case "disable":
			if domain, err = findDomain(ctx, db, workspaceID, hostname, true); err == nil {
				domain.Status = models.LinkDomainDisabled
				err = s.saveDomain(ctx, db, &domain)
			}
		default:
			err = invalid("Choose add, verify, default or disable")
		}
		return err
	})
	if err != nil {
		return LinkDomain{}, err
	}
	return viewDomain(domain, true), nil
}

func findDomain(ctx context.Context, db bun.IDB, workspaceID, hostname string, lock bool) (models.TrackedLinkDomain, error) {
	var domain models.TrackedLinkDomain
	query := db.NewSelect().Model(&domain).Where("workspace_id = ? AND hostname = ?", workspaceID, hostname)
	if lock {
		query = query.For("UPDATE")
	}
	err := query.Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return domain, requestError{ErrNotFound, "This domain is not in this workspace"}
	}
	if err != nil {
		return domain, fmt.Errorf("read link domain: %w", err)
	}
	return domain, nil
}

func (s *Service) saveDomain(ctx context.Context, db bun.IDB, domain *models.TrackedLinkDomain) error {
	domain.UpdatedAt = s.now().UTC()
	_, err := db.NewUpdate().Model(domain).Column("status", "challenge", "is_default", "verified_at", "updated_at").WherePK().Exec(ctx)
	if database.IsUniqueViolation(err, "tracked_link_domains_active_idx") {
		return conflict("This domain is already active in another workspace")
	}
	if err != nil {
		return fmt.Errorf("save link domain: %w", err)
	}
	return nil
}

// Only active and pending claims consume the Workspace allowance.
func (s *Service) domainLimit() int {
	if s.cfg.Hosted {
		return 10
	}
	return 0
}

// addDomain starts a claim, or restarts a disabled one with a new challenge.
func (s *Service) addDomain(ctx context.Context, db bun.IDB, workspaceID, userID, rawHostname string) (models.TrackedLinkDomain, error) {
	var none models.TrackedLinkDomain
	if s.cfg.CNAME == "" {
		return none, conflict("This OpenPost installation has no CNAME target for link domains")
	}
	hostname, err := brandedHostname(rawHostname, s.cfg)
	if err != nil {
		return none, err
	}
	rows, err := workspaceDomains(ctx, db, workspaceID)
	if err != nil {
		return none, err
	}
	var domain models.TrackedLinkDomain
	existing := false
	used := 0
	for _, row := range rows {
		switch {
		case row.Hostname == hostname && row.Status != models.LinkDomainDisabled:
			return row, nil
		case row.Hostname == hostname:
			domain, existing = row, true
		case row.Status != models.LinkDomainDisabled:
			used++
		}
	}
	if limit := s.domainLimit(); limit > 0 && used >= limit {
		return none, conflict(fmt.Sprintf("This workspace has reached its limit of %d branded domains. Disable an unused domain to add another", limit))
	}
	challenge := make([]byte, 20)
	if _, err = rand.Read(challenge); err != nil {
		return none, err
	}
	now := s.now().UTC()
	if !existing {
		domain = models.TrackedLinkDomain{ID: uuid.NewString(), WorkspaceID: workspaceID, Hostname: hostname, CreatedBy: userID, CreatedAt: now}
	}
	domain.Status, domain.VerifiedAt = models.LinkDomainPending, nil
	domain.Challenge = "openpost-verify=" + hex.EncodeToString(challenge)
	if existing {
		return domain, s.saveDomain(ctx, db, &domain)
	}
	domain.UpdatedAt = now
	if _, err = db.NewInsert().Model(&domain).Exec(ctx); err != nil {
		return none, fmt.Errorf("add link domain: %w", err)
	}
	return domain, nil
}

func (s *Service) clearDefault(ctx context.Context, db bun.IDB, workspaceID string) error {
	_, err := db.NewUpdate().Model((*models.TrackedLinkDomain)(nil)).Set("is_default = false").Set("updated_at = ?", s.now().UTC()).
		Where("workspace_id = ? AND is_default", workspaceID).Exec(ctx)
	if err != nil {
		return fmt.Errorf("clear default link domain: %w", err)
	}
	return nil
}

func (s *Service) setDefault(ctx context.Context, db bun.IDB, workspaceID, hostname string) (models.TrackedLinkDomain, error) {
	domain, err := findDomain(ctx, db, workspaceID, hostname, true)
	if err != nil {
		return domain, err
	}
	if domain.Status != models.LinkDomainActive {
		return domain, conflict("Verify this domain before making it the default")
	}
	if err = s.clearDefault(ctx, db, workspaceID); err != nil {
		return domain, err
	}
	domain.IsDefault = true
	return domain, s.saveDomain(ctx, db, &domain)
}

// verifyDomain activates a pending claim after all three checks pass. The
// network checks run outside the transaction; the claim is compared again
// before activation. A failed recheck of an active domain reports the problem
// without stopping live links.
func (s *Service) verifyDomain(ctx context.Context, workspaceID, hostname string) (LinkDomain, error) {
	claim, err := findDomain(ctx, s.db, workspaceID, hostname, false)
	if err != nil {
		return LinkDomain{}, err
	}
	if claim.Status == models.LinkDomainDisabled {
		return LinkDomain{}, conflict("Add this domain again before verifying it")
	}
	if err = s.checkClaim(ctx, claim); err != nil {
		return LinkDomain{}, err
	}
	var domain models.TrackedLinkDomain
	err = organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, db bun.IDB) error {
		var err error
		if domain, err = findDomain(ctx, db, workspaceID, hostname, true); err != nil {
			return err
		}
		if domain.Status == models.LinkDomainDisabled || domain.Challenge != claim.Challenge {
			return conflict("This domain changed while it was being checked. Try again")
		}
		if domain.Status == models.LinkDomainPending && (s.cfg.SharedHost == "" || s.cfg.StopSharedIssuance) {
			// Without a shared domain the first working one is the only choice.
			rows, err := workspaceDomains(ctx, db, workspaceID)
			if err != nil {
				return err
			}
			if !slices.ContainsFunc(rows, func(row models.TrackedLinkDomain) bool { return row.IsDefault }) {
				domain.IsDefault = true
			}
		}
		now := s.now().UTC()
		domain.Status, domain.VerifiedAt = models.LinkDomainActive, &now
		return s.saveDomain(ctx, db, &domain)
	})
	if err != nil {
		return LinkDomain{}, err
	}
	return viewDomain(domain, true), nil
}

func (s *Service) checkClaim(ctx context.Context, claim models.TrackedLinkDomain) error {
	if s.cfg.CNAME == "" {
		return conflict("This OpenPost installation has no CNAME target for link domains")
	}
	ctx, cancel := context.WithTimeout(ctx, verificationBudget)
	defer cancel()
	records, err := s.verifier.LookupTXT(ctx, challengeRecord+claim.Hostname+".")
	if err != nil || !slices.ContainsFunc(records, func(record string) bool { return strings.TrimSpace(record) == claim.Challenge }) {
		return conflict("The TXT record for " + challengeRecord + claim.Hostname + " is missing or different. DNS changes can take a while")
	}
	if !s.pointsHere(ctx, claim.Hostname) {
		return conflict("The CNAME record for " + claim.Hostname + " does not point to " + s.cfg.CNAME + " yet")
	}
	body, err := s.verifier.FetchProbe(ctx, "https://"+claim.Hostname+ProbePathPrefix+claim.ID)
	if err != nil || subtle.ConstantTimeCompare([]byte(body), []byte(probeToken(claim))) != 1 {
		return conflict("DNS is ready, but https://" + claim.Hostname + " does not reach OpenPost yet. The certificate can take a few minutes")
	}
	return nil
}

// pointsHere compares final names because a resolver follows the whole chain,
// and the configured target may itself be a CNAME. The HTTPS probe, not this
// check, proves where requests arrive.
func (s *Service) pointsHere(ctx context.Context, hostname string) bool {
	name, err := s.verifier.LookupCNAME(ctx, hostname+".")
	if err != nil {
		return false
	}
	if name, err = normalizeHost(name); err != nil || name == hostname {
		return false
	}
	if name == s.cfg.CNAME {
		return true
	}
	target, err := s.verifier.LookupCNAME(ctx, s.cfg.CNAME+".")
	if err != nil {
		return false
	}
	target, err = normalizeHost(target)
	return err == nil && name == target
}
