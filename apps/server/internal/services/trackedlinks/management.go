package trackedlinks

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	// HostedMonthlyLinks is the Hosted allowance per Workspace and UTC month.
	HostedMonthlyLinks = 5000
	maxBatch           = 100
	defaultPageSize    = 50
	maxPageSize        = 200
	generatedSlugSize  = 9
	slugAttempts       = 5
	// slugAlphabet leaves out characters that are easy to misread.
	slugAlphabet = "23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ"
)

// Service owns link and domain changes for a Workspace. Callers authorize the
// actor first.
type Service struct {
	db       *bun.DB
	cfg      Config
	now      func() time.Time
	verifier domainVerifier
	sites    siteFetcher
}

func NewService(db *bun.DB, cfg Config) *Service {
	cfg.SharedHost, _ = normalizeHost(cfg.SharedHost)
	cfg.CNAME, _ = normalizeHost(cfg.CNAME)
	service := &Service{db: db, cfg: cfg, now: time.Now, verifier: newNetworkVerifier()}
	if loader, err := sourcecontext.New(sourcecontext.Config{Timeout: iconTimeout}); err == nil {
		service.sites = loader
	}
	return service
}

func (s *Service) monthlyLimit() int {
	if s.cfg.Hosted {
		return HostedMonthlyLinks
	}
	return 0
}

type ListOptions struct {
	// Actor sees how often its own accounts used each link.
	Actor workspaceaccess.ActorFacts
	Query string
	// Origin keeps only links created there. Empty lists every link.
	Origin string
	Limit  int
	Offset int
}

// Library returns one page of links with everything the link screens need.
func (s *Service) Library(ctx context.Context, workspaceID string, options ListOptions, administer bool) (TrackedLinkLibrary, error) {
	if options.Limit <= 0 {
		options.Limit = defaultPageSize
	}
	options.Limit = min(options.Limit, maxPageSize)
	options.Offset = max(options.Offset, 0)
	rows := []models.TrackedLink{}
	query := selectLinks(s.db, &rows).Where("link.workspace_id = ?", workspaceID)
	switch options.Origin {
	case "":
	case models.TrackedLinkStandalone, models.TrackedLinkFromPost:
		query = query.Where("link.origin = ?", options.Origin)
	default:
		return TrackedLinkLibrary{}, invalid("origin must be standalone or post")
	}
	if term := strings.TrimSpace(options.Query); term != "" {
		pattern := "%" + strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(term) + "%"
		query = query.Where("concat_ws(' ', link.title, link.campaign, link.domain || '/' || link.slug, link.destination, link.tags::text) ILIKE ?", pattern)
	}
	total, err := query.Order("link.created_at DESC", "link.id").Limit(int64(options.Limit)).Offset(int64(options.Offset)).ScanAndCount(ctx)
	if err != nil {
		return TrackedLinkLibrary{}, fmt.Errorf("list tracked links: %w", err)
	}
	domains, defaultDomain, err := s.domains(ctx, workspaceID, administer)
	if err != nil {
		return TrackedLinkLibrary{}, err
	}
	used, err := usedThisMonth(ctx, s.db, workspaceID, s.now())
	if err != nil {
		return TrackedLinkLibrary{}, err
	}
	links := viewLinks(rows)
	if err = addActivity(ctx, s.db, options.Actor, links); err != nil {
		return TrackedLinkLibrary{}, err
	}
	return TrackedLinkLibrary{Links: links, Domains: domains, DefaultDomain: defaultDomain, CanAdminister: administer, Total: int(total), Used: used, Limit: s.monthlyLimit(), DomainLimit: s.domainLimit(), CNAME: s.cfg.CNAME}, nil
}

// Get returns one link in the Workspace.
func (s *Service) Get(ctx context.Context, workspaceID, id string) (TrackedLink, error) {
	links, err := loadLinks(ctx, s.db, workspaceID, []string{id})
	if err != nil {
		return TrackedLink{}, err
	}
	return links[0], nil
}

// Create adds a batch in one transaction. Retrying the same request ID returns
// the links it made the first time.
func (s *Service) Create(ctx context.Context, workspaceID, userID, requestID string, inputs []TrackedLinkInput) ([]TrackedLink, error) {
	requestID = strings.TrimSpace(requestID)
	if err := s.canIssue(ctx, workspaceID, userID); err != nil {
		return nil, err
	}
	hash, err := batchHash(requestID, inputs)
	if err != nil {
		return nil, err
	}
	var links []TrackedLink
	err = organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, db bun.IDB) error {
		// The Organization lock serializes receipts and the monthly count.
		var receipt models.TrackedLinkRequest
		err := db.NewSelect().Model(&receipt).Where("workspace_id = ? AND request_id = ?", workspaceID, requestID).Scan(ctx)
		if err == nil {
			if receipt.PayloadHash != hash {
				return conflict("This request was already used for different links. Try again")
			}
			links, err = loadLinks(ctx, db, workspaceID, receipt.LinkIDs)
			return err
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("read link request: %w", err)
		}
		now := s.now().UTC().Truncate(time.Microsecond)
		if err = s.checkAllowance(ctx, db, workspaceID, len(inputs), now); err != nil {
			return err
		}
		ids := make([]string, len(inputs))
		for index, input := range inputs {
			if ids[index], err = s.createOne(ctx, db, workspaceID, userID, input, now); err != nil {
				return atLink(err, index, len(inputs))
			}
		}
		if err = queueSiteIcons(ctx, db, ids); err != nil {
			return err
		}
		receipt = models.TrackedLinkRequest{WorkspaceID: workspaceID, RequestID: requestID, PayloadHash: hash, LinkIDs: ids, CreatedAt: now}
		if _, err = db.NewInsert().Model(&receipt).Exec(ctx); err != nil {
			return fmt.Errorf("save link request: %w", err)
		}
		links, err = loadLinks(ctx, db, workspaceID, ids)
		return err
	})
	if err != nil {
		return nil, err
	}
	return links, nil
}

// batchHash checks the batch envelope and fingerprints its contents, so a
// reused request ID with different links is caught.
func batchHash(requestID string, inputs []TrackedLinkInput) (string, error) {
	if requestID == "" || len(requestID) > 200 || !utf8.ValidString(requestID) || strings.ContainsRune(requestID, 0) {
		return "", invalid("request_id must be 1 to 200 characters")
	}
	if len(inputs) < 1 || len(inputs) > maxBatch {
		return "", invalid("Create between 1 and 100 links at a time")
	}
	// Keep the pre-origin receipt format for standalone links. Omission
	// and the explicit default represent the same request.
	canonical := slices.Clone(inputs)
	for i := range canonical {
		if canonical[i].Origin == "standalone" {
			canonical[i].Origin = ""
		}
	}
	payload, err := json.Marshal(canonical)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:]), nil
}

func (s *Service) checkAllowance(ctx context.Context, db bun.IDB, workspaceID string, count int, now time.Time) error {
	limit := s.monthlyLimit()
	if limit == 0 {
		return nil
	}
	used, err := usedThisMonth(ctx, db, workspaceID, now)
	if err != nil {
		return err
	}
	if used+count > limit {
		return requestError{ErrQuota, fmt.Sprintf("This workspace can create %d more links this month", max(limit-used, 0))}
	}
	return nil
}

// atLink names the failing row of a batch.
func atLink(err error, index, count int) error {
	var rejected requestError
	if count > 1 && errors.As(err, &rejected) {
		return requestError{rejected.kind, fmt.Sprintf("Link %d: %s", index+1, rejected.message)}
	}
	return err
}

func (s *Service) createOne(ctx context.Context, db bun.IDB, workspaceID, userID string, input TrackedLinkInput, now time.Time) (string, error) {
	domain, shared, err := s.creationDomain(ctx, db, workspaceID, input.Domain)
	if err != nil {
		return "", err
	}
	route, err := parseRouting(input)
	if err != nil {
		return "", err
	}
	if err = s.validateRouting(ctx, db, route, now); err != nil {
		return "", err
	}
	expiresAt, err := parseTime("expires_at", input.ExpiresAt)
	if err != nil {
		return "", err
	}
	if err = validateExpiry(expiresAt, route.switchAt, now); err != nil {
		return "", err
	}
	origin, err := creationOrigin(input.Origin)
	if err != nil {
		return "", err
	}
	link := models.TrackedLink{
		Origin: origin,
		ID:     uuid.NewString(), WorkspaceID: workspaceID, Domain: domain, Status: models.TrackedLinkActive,
		Destination: route.destination, NextDestination: route.nextDestination, SwitchAt: route.switchAt, Targets: route.targets,
		ExpiresAt: expiresAt, Revision: 1, CreatedBy: userID, CreatedAt: now, UpdatedAt: now,
	}
	if err = applyDetails(&link, input); err != nil {
		return "", err
	}
	if link.Slug, err = reserveSlug(ctx, db, domain, strings.TrimSpace(input.Slug), shared); err != nil {
		return "", err
	}
	if _, err = db.NewInsert().Model(&link).Exec(ctx); err != nil {
		return "", fmt.Errorf("create tracked link: %w", err)
	}
	return link.ID, nil
}

// reserveSlug takes an address that has never been issued on the domain.
func reserveSlug(ctx context.Context, db bun.IDB, domain, custom string, shared bool) (string, error) {
	if custom != "" && shared {
		return "", invalid("Custom endings need your own domain")
	}
	if custom != "" && !slugPattern.MatchString(custom) {
		return "", invalid("Use letters, numbers, hyphens and underscores for the link ending, up to 100 characters")
	}
	for range slugAttempts {
		slug := custom
		if slug == "" {
			var err error
			if slug, err = randomSlug(); err != nil {
				return "", err
			}
		}
		result, err := db.NewInsert().Model(&models.TrackedLinkAddress{Domain: domain, Slug: slug}).On("CONFLICT DO NOTHING").Exec(ctx)
		if err != nil {
			return "", fmt.Errorf("reserve link address: %w", err)
		}
		if added, err := result.RowsAffected(); err != nil {
			return "", err
		} else if added == 1 {
			return slug, nil
		}
		if custom != "" {
			return "", conflict("This link ending is already used on " + domain)
		}
	}
	return "", errors.New("could not generate an unused link address")
}

func randomSlug() (string, error) {
	slug := make([]byte, generatedSlugSize)
	for index := range slug {
		position, err := rand.Int(rand.Reader, big.NewInt(int64(len(slugAlphabet))))
		if err != nil {
			return "", err
		}
		slug[index] = slugAlphabet[position.Int64()]
	}
	return string(slug), nil
}

// Update replaces the editable fields. The row lock makes the revision and
// locked checks hold against a post that claims the link at the same time.
func (s *Service) Update(ctx context.Context, workspaceID, id string, input TrackedLinkUpdate) (TrackedLink, error) {
	var updated TrackedLink
	err := s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var link models.TrackedLink
		err := tx.NewSelect().Model(&link).Where("id = ? AND workspace_id = ?", id, workspaceID).For("UPDATE").Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return requestError{ErrNotFound, "Link not found"}
		}
		if err != nil {
			return fmt.Errorf("read tracked link: %w", err)
		}
		if link.Revision != input.Revision {
			return conflict("This link changed. Reload it and try again")
		}
		now := s.now().UTC().Truncate(time.Microsecond)
		if err = s.applyUpdate(ctx, tx, &link, input, now); err != nil {
			return err
		}
		link.Revision++
		link.UpdatedAt = now
		if _, err = tx.NewUpdate().Model(&link).
			Column("destination", "title", "campaign", "tags", "status", "expires_at", "next_destination", "switch_at", "targets", "revision", "updated_at").
			WherePK().Exec(ctx); err != nil {
			return fmt.Errorf("update tracked link: %w", err)
		}
		if err = queueSiteIcons(ctx, tx, []string{id}); err != nil {
			return err
		}
		links, err := loadLinks(ctx, tx, workspaceID, []string{id})
		if err == nil {
			updated = links[0]
		}
		return err
	})
	return updated, err
}

func validateLinkIdentity(link *models.TrackedLink, input TrackedLinkInput) error {
	if domain, err := normalizeHost(input.Domain); err != nil || (domain != "" && domain != link.Domain) {
		return invalid("A link keeps its domain. Create a new link to use another one")
	}
	if slug := strings.TrimSpace(input.Slug); slug != "" && slug != link.Slug {
		return invalid("A link keeps its ending. Create a new link to use another one")
	}
	if input.Origin != "" && input.Origin != link.Origin {
		return invalid("You cannot change a link’s origin after creation")
	}
	return nil
}

func (s *Service) applyUpdate(ctx context.Context, db bun.IDB, link *models.TrackedLink, input TrackedLinkUpdate, now time.Time) error {
	if err := validateLinkIdentity(link, input.TrackedLinkInput); err != nil {
		return err
	}
	if !slices.Contains([]string{models.TrackedLinkActive, models.TrackedLinkPaused, models.TrackedLinkArchived}, input.Status) {
		return invalid("Choose active, paused or archived")
	}
	route, err := parseRouting(input.TrackedLinkInput)
	if err != nil {
		return err
	}
	expiresAt, err := parseTime("expires_at", input.ExpiresAt)
	if err != nil {
		return err
	}
	// Unchanged values skip validation, so a link can always be paused or
	// renamed, even after its scheduled change or expiry has passed.
	rerouted := !route.equal(storedRouting(*link))
	if rerouted {
		if link.Locked {
			return conflict("A reviewed or published post uses this link, so its destination cannot change. Create a new link")
		}
		if err = s.validateRouting(ctx, db, route, now); err != nil {
			return err
		}
	}
	if rerouted || !sameTime(expiresAt, link.ExpiresAt) {
		if err = validateExpiry(expiresAt, route.switchAt, now); err != nil {
			return err
		}
	}
	link.Destination, link.NextDestination, link.SwitchAt, link.Targets = route.destination, route.nextDestination, route.switchAt, route.targets
	link.ExpiresAt, link.Status = expiresAt, input.Status
	return applyDetails(link, input.TrackedLinkInput)
}

// creationOrigin defaults to standalone, so imports and API clients that omit
// it are never counted as composer links.
func creationOrigin(origin string) (string, error) {
	switch origin {
	case "":
		return models.TrackedLinkStandalone, nil
	case models.TrackedLinkStandalone, models.TrackedLinkFromPost:
		return origin, nil
	}
	return "", invalid("origin must be standalone or post")
}

func validateExpiry(expiresAt, switchAt *time.Time, now time.Time) error {
	if expiresAt == nil {
		return nil
	}
	if !expiresAt.After(now) {
		return invalid("Choose a future expiry time")
	}
	if switchAt != nil && !switchAt.Before(*expiresAt) {
		return invalid("The destination change must happen before the link expires")
	}
	return nil
}

// validateRouting also refuses other tracked links, which would hide the real
// destination and could loop.
func (s *Service) validateRouting(ctx context.Context, db bun.IDB, route routing, now time.Time) error {
	hosts, err := route.validate(now)
	if err != nil {
		return err
	}
	managed := slices.ContainsFunc(hosts, func(host string) bool { return host == s.cfg.SharedHost || host == s.cfg.CNAME })
	if !managed {
		managed, err = db.NewSelect().Model((*models.TrackedLinkDomain)(nil)).
			Where("hostname IN ? AND status = ?", bun.Tuple(hosts), models.LinkDomainActive).Exists(ctx)
		if err != nil {
			return fmt.Errorf("check destination host: %w", err)
		}
	}
	if managed {
		return invalid("Use the final destination, not another short link")
	}
	return nil
}

// addActivity fills the daily clicks and the posts of one page of links in a
// single read, so a list never asks once per link.
func addActivity(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, links []TrackedLink) error {
	if len(links) == 0 {
		return nil
	}
	positions := make(map[string]int, len(links))
	ids := make([]string, len(links))
	for index, link := range links {
		positions[link.ID], ids[index] = index, link.ID
	}
	var rows []struct {
		LinkID    string
		Trend     []int64  `bun:",array"`
		Posts     int      `bun:"posts"`
		Platforms []string `bun:",array"`
	}
	err := db.NewRaw(`WITH chosen AS (
  SELECT l.id, (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC'))::date AS today
  FROM tracked_links l JOIN workspaces w ON w.id = l.workspace_id WHERE l.id IN ?
 ), daily AS (
  SELECT r.link_id, r.day, sum(r.clicks)::bigint AS clicks FROM tracked_link_rollups r JOIN chosen ON chosen.id = r.link_id
  WHERE r.dimension = 'total' AND r.day BETWEEN chosen.today - 29 AND chosen.today GROUP BY 1, 2
 ), used AS (
  SELECT link_id, count(DISTINCT publication_id) AS posts, array_agg(DISTINCT platform) AS platforms
  FROM tracked_link_placements WHERE link_id IN ? AND publication_id IS NOT NULL AND ? GROUP BY 1
 )
 SELECT chosen.id AS link_id,
  CASE WHEN EXISTS (SELECT FROM daily WHERE link_id = chosen.id) THEN
   ARRAY(SELECT coalesce(daily.clicks, 0) FROM generate_series(29, 0, -1) AS ago
    LEFT JOIN daily ON daily.link_id = chosen.id AND daily.day = chosen.today - ago ORDER BY ago DESC)
  ELSE '{}'::bigint[] END AS trend,
  coalesce(used.posts, 0) AS posts, coalesce(used.platforms, '{}'::text[]) AS platforms
 FROM chosen LEFT JOIN used ON used.link_id = chosen.id`, bun.Tuple(ids), bun.Tuple(ids), externalapps.SeesAccount(actor, "tracked_link_placements.account_id")).Scan(ctx, &rows)
	if err != nil {
		return fmt.Errorf("read link activity: %w", err)
	}
	for _, row := range rows {
		link := &links[positions[row.LinkID]]
		link.Trend, link.Posts, link.Platforms = row.Trend, row.Posts, row.Platforms
	}
	return nil
}

// selectLinks reads links with their stored 30-day click totals and site icon.
func selectLinks(db bun.IDB, rows *[]models.TrackedLink) *bun.SelectQuery {
	return db.NewSelect().Model(rows).ColumnExpr("link.*").
		ColumnExpr("coalesce((SELECT totals.clicks FROM tracked_link_totals AS totals WHERE totals.link_id = link.id), 0) AS clicks").
		ColumnExpr("coalesce((SELECT icon.digest FROM link_site_icons AS icon WHERE icon.host = link.destination_host), '') AS icon_digest")
}

// loadLinks returns every requested link in the requested order.
func loadLinks(ctx context.Context, db bun.IDB, workspaceID string, ids []string) ([]TrackedLink, error) {
	rows := []models.TrackedLink{}
	if err := selectLinks(db, &rows).Where("link.workspace_id = ? AND link.id IN ?", workspaceID, bun.Tuple(ids)).Scan(ctx); err != nil {
		return nil, fmt.Errorf("read tracked links: %w", err)
	}
	if len(rows) != len(ids) {
		return nil, requestError{ErrNotFound, "Link not found"}
	}
	slices.SortFunc(rows, func(a, b models.TrackedLink) int { return slices.Index(ids, a.ID) - slices.Index(ids, b.ID) })
	return viewLinks(rows), nil
}

func viewLinks(rows []models.TrackedLink) []TrackedLink {
	links := make([]TrackedLink, len(rows))
	for index, row := range rows {
		links[index] = ViewLink(row)
	}
	return links
}

func usedThisMonth(ctx context.Context, db bun.IDB, workspaceID string, now time.Time) (int, error) {
	now = now.UTC()
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	used, err := db.NewSelect().Model((*models.TrackedLink)(nil)).
		Where("workspace_id = ? AND created_at >= ? AND created_at < ?", workspaceID, month, month.AddDate(0, 1, 0)).Count(ctx)
	if err != nil {
		return 0, fmt.Errorf("count tracked links: %w", err)
	}
	return int(used), nil
}
