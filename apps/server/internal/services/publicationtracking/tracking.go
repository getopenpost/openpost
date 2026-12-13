// Package publicationtracking ties a post's tracked URL assignments to the
// Workspace links they name, and freezes those links once a post is reviewed,
// queued or published. Text projection belongs to publicationsource.
package publicationtracking

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/uptrace/bun"
)

// ErrUnavailable reports a tracked link a post cannot be sent with.
var ErrUnavailable = errors.New("tracked link unavailable")

type linkError string

func (e linkError) Error() string { return string(e) }
func (linkError) Unwrap() error   { return ErrUnavailable }

// DeliveryFailure tells the owner what to fix instead of blaming the provider.
func (e linkError) DeliveryFailure() deliveryfailure.Failure {
	return deliveryfailure.Failure{
		Kind: deliveryfailure.KindValidation, Code: "tracked_link_unavailable", Action: deliveryfailure.ActionEdit,
		Message: strings.ToUpper(string(e[:1])) + string(e[1:]) + ".",
	}
}

const (
	errForeign  = linkError("a tracked link does not belong to this workspace or account")
	errMismatch = linkError("a tracked link opens a different page than the original URL; track the URL again")
)

// Problem is one output that cannot be sent with its tracked links.
type Problem struct {
	RenditionID string
	Err         error
}

type use struct {
	renditionID string
	link        publicationsource.TrackedLink
	at          time.Time
}

// ValidateAssignments rejects forged choices before they are stored. Choices
// that were already stored are left to readiness, so a link that changed since
// never blocks saving the text around it.
func ValidateAssignments(ctx context.Context, db bun.IDB, workspaceID string, next, previous []map[string]any) error {
	type identity struct{ account, link, url, short string }
	known := map[identity]bool{}
	for _, settings := range previous {
		links, err := publicationsource.ReadTrackedLinks(settings)
		if err != nil {
			continue
		}
		for _, link := range links {
			known[identity{link.AccountID, link.LinkID, link.URL, link.ShortURL}] = true
		}
	}
	var added []publicationsource.TrackedLink
	for _, settings := range next {
		links, err := publicationsource.ReadTrackedLinks(settings)
		if err != nil {
			return err
		}
		for _, link := range links {
			if !known[identity{link.AccountID, link.LinkID, link.URL, link.ShortURL}] {
				added = append(added, link)
			}
		}
	}
	if len(added) == 0 {
		return nil
	}
	accountIDs := make([]string, 0, len(added))
	linkIDs := make([]string, 0, len(added))
	for _, link := range added {
		accountIDs = append(accountIDs, link.AccountID)
		linkIDs = append(linkIDs, link.LinkID)
	}
	accountIDs = unique(accountIDs)
	count, err := db.NewSelect().Model((*models.SocialAccount)(nil)).
		Where("id IN (?) AND workspace_id = ?", bun.List(accountIDs), workspaceID).Count(ctx)
	if err != nil {
		return fmt.Errorf("read tracked link accounts: %w", err)
	}
	if int(count) != len(accountIDs) {
		return errForeign
	}
	stored, err := loadLinks(ctx, db, workspaceID, unique(linkIDs), false)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	for _, link := range added {
		if err := checkIdentity(link, stored, now); err != nil {
			return err
		}
	}
	return nil
}

// Check reports outputs whose tracked links cannot be sent. An empty rendition
// list covers every destination of the post.
func Check(ctx context.Context, db bun.IDB, publicationID string, renditionIDs []string) ([]Problem, error) {
	workspaceID, uses, err := loadUses(ctx, db, publicationID, renditionIDs)
	if err != nil || len(uses) == 0 {
		return nil, err
	}
	stored, err := loadLinks(ctx, db, workspaceID, linkIDs(uses), false)
	if err != nil {
		return nil, err
	}
	return problems(uses, stored, nil), nil
}

// Require is the late fence before a provider write.
func Require(ctx context.Context, db bun.IDB, publicationID, renditionID string) error {
	found, err := Check(ctx, db, publicationID, []string{renditionID})
	if err != nil || len(found) == 0 {
		return err
	}
	return found[0].Err
}

// Lock validates the links of the selected destinations and freezes their
// routing in the caller's transaction. The row locks make it safe against a
// concurrent link edit. Expiry is checked against runAt by
// destination, then its own schedule, then the post's.
func Lock(ctx context.Context, db bun.IDB, publicationID string, renditionIDs []string, runAt map[string]time.Time) error {
	workspaceID, uses, err := loadUses(ctx, db, publicationID, renditionIDs)
	if err != nil || len(uses) == 0 {
		return err
	}
	ids := linkIDs(uses)
	stored, err := loadLinks(ctx, db, workspaceID, ids, true)
	if err != nil {
		return err
	}
	if found := problems(uses, stored, runAt); len(found) > 0 {
		return found[0].Err
	}
	if _, err := db.NewUpdate().Model((*models.TrackedLink)(nil)).Set("locked = true").
		Where("id IN (?) AND workspace_id = ? AND NOT locked", bun.List(ids), workspaceID).Exec(ctx); err != nil {
		return fmt.Errorf("lock tracked links: %w", err)
	}
	return nil
}

func problems(uses []use, stored map[string]models.TrackedLink, runAt map[string]time.Time) []Problem {
	now := time.Now().UTC()
	var found []Problem
	for _, item := range uses {
		sendAt := item.at
		if queued, found := runAt[item.renditionID]; found {
			sendAt = queued
		}
		if sendAt.Before(now) {
			sendAt = now
		}
		if err := checkDelivery(item.link, stored, now, sendAt); err != nil {
			found = append(found, Problem{RenditionID: item.renditionID, Err: err})
		}
	}
	return found
}

func checkDelivery(link publicationsource.TrackedLink, stored map[string]models.TrackedLink, now, sendAt time.Time) error {
	if err := checkIdentity(link, stored, now); err != nil {
		return err
	}
	row := stored[link.LinkID]
	switch {
	case row.Status == models.TrackedLinkPaused:
		return linkError(fmt.Sprintf("the tracked link %s is paused; resume it or use the original URL", link.ShortURL))
	case row.Status != models.TrackedLinkActive:
		return linkError(fmt.Sprintf("the tracked link %s is archived; restore it or use the original URL", link.ShortURL))
	case row.ExpiresAt != nil && !row.ExpiresAt.After(sendAt):
		return linkError(fmt.Sprintf("the tracked link %s expires before this post is sent; extend it or use the original URL", link.ShortURL))
	case row.SwitchAt != nil && row.SwitchAt.After(now):
		return linkError(fmt.Sprintf("the tracked link %s is set to change destination; remove that change before sending", link.ShortURL))
	}
	return nil
}

// checkIdentity compares an assignment with the stored link. The short URL and
// every page it can open must be the ones the author's URL stands for. Only
// campaign parameters may differ.
func checkIdentity(link publicationsource.TrackedLink, stored map[string]models.TrackedLink, now time.Time) error {
	row, found := stored[link.LinkID]
	if !found || link.ShortURL != ShortURL(row) {
		return errForeign
	}
	for _, target := range currentTargets(row, now) {
		if !samePage(link.URL, target) {
			return errMismatch
		}
	}
	return nil
}

// ShortURL is the only address an assignment may publish for a link.
func ShortURL(link models.TrackedLink) string { return "https://" + link.Domain + "/" + link.Slug }

func currentTargets(link models.TrackedLink, now time.Time) []string {
	if link.SwitchAt != nil && !link.SwitchAt.After(now) {
		return []string{link.NextDestination}
	}
	if len(link.Targets) == 0 {
		return []string{link.Destination}
	}
	targets := make([]string, 0, len(link.Targets))
	for _, target := range link.Targets {
		targets = append(targets, target.URL)
	}
	return targets
}

func samePage(original, destination string) bool {
	if original == destination {
		return true
	}
	left, leftErr := url.Parse(original)
	right, rightErr := url.Parse(destination)
	if leftErr != nil || rightErr != nil {
		return false
	}
	return strings.EqualFold(left.Scheme, right.Scheme) && strings.EqualFold(left.Host, right.Host) &&
		left.User.String() == right.User.String() &&
		strings.TrimSuffix(left.EscapedPath(), "/") == strings.TrimSuffix(right.EscapedPath(), "/") &&
		left.EscapedFragment() == right.EscapedFragment() &&
		slices.Equal(pageQuery(left.RawQuery), pageQuery(right.RawQuery))
}

// pageQuery keeps every parameter except campaign tags, in order.
func pageQuery(raw string) []string {
	pairs := []string{}
	for pair := range strings.SplitSeq(raw, "&") {
		decoded, err := url.QueryUnescape(pair)
		if err != nil {
			decoded = pair
		}
		if pair != "" && !strings.HasPrefix(strings.ToLower(decoded), "utm_") {
			pairs = append(pairs, decoded)
		}
	}
	return pairs
}

// loadUses lists the assignments that unpublished text of each destination
// still has to deliver. Posts without tracking cost one query.
func loadUses(ctx context.Context, db bun.IDB, publicationID string, renditionIDs []string) (string, []use, error) {
	var canonical []models.PublicationSegment
	if err := db.NewSelect().Model(&canonical).Where("publication_id = ?", publicationID).
		Order("position ASC").Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, fmt.Errorf("read tracked sources: %w", err)
	}
	if !publicationsource.HasTrackedLinks(canonical) {
		return "", nil, nil
	}
	var publication models.Publication
	if err := db.NewSelect().Model(&publication).Where("id = ?", publicationID).Scan(ctx); err != nil {
		return "", nil, fmt.Errorf("read tracked publication: %w", err)
	}
	var renditions []models.Rendition
	query := db.NewSelect().Model(&renditions).Where("publication_id = ?", publicationID).Order("position ASC", "id ASC")
	if len(renditionIDs) > 0 {
		query = query.Where("id IN (?)", bun.List(unique(renditionIDs)))
	}
	if err := query.Scan(ctx); err != nil {
		return "", nil, fmt.Errorf("read tracked destinations: %w", err)
	}
	if len(renditions) == 0 {
		return publication.WorkspaceID, nil, nil
	}
	ids := make([]string, 0, len(renditions))
	for _, rendition := range renditions {
		ids = append(ids, rendition.ID)
	}
	var rows []models.RenditionSegment
	if err := db.NewSelect().Model(&rows).Where("rendition_id IN (?)", bun.List(ids)).
		Order("rendition_id ASC", "position ASC").Scan(ctx); err != nil {
		return "", nil, fmt.Errorf("read tracked outputs: %w", err)
	}
	outputs := map[string][]models.RenditionSegment{}
	for _, row := range rows {
		outputs[row.RenditionID] = append(outputs[row.RenditionID], row)
	}
	return collectUses(publication, canonical, renditions, outputs)
}

func collectUses(publication models.Publication, canonical []models.PublicationSegment, renditions []models.Rendition, outputs map[string][]models.RenditionSegment) (string, []use, error) {
	var uses []use
	for _, rendition := range renditions {
		at := publication.ScheduledAt
		if !rendition.ScheduleOverride.IsZero() {
			at = rendition.ScheduleOverride
		}
		for _, output := range outputs[rendition.ID] {
			if output.Status == models.RenditionStatusPublished {
				continue
			}
			for _, source := range publicationsource.TrackedSources(canonical, output, len(outputs[rendition.ID])) {
				links, err := publicationsource.SourceTrackedLinks(source, rendition.SocialAccountID)
				if err != nil {
					return "", nil, errors.Join(ErrUnavailable, err)
				}
				for _, link := range links {
					uses = append(uses, use{rendition.ID, link, at})
				}
			}
		}
	}
	return publication.WorkspaceID, uses, nil
}

// loadLinks reads links in a stable order so concurrent locks cannot deadlock.
// A branded hostname must still belong to the Workspace; the shared hostname
// has no domain row.
func loadLinks(ctx context.Context, db bun.IDB, workspaceID string, ids []string, lock bool) (map[string]models.TrackedLink, error) {
	var rows []models.TrackedLink
	query := db.NewSelect().Model(&rows).
		Where("link.id IN (?) AND link.workspace_id = ?", bun.List(ids), workspaceID).
		Where("NOT EXISTS (SELECT 1 FROM tracked_link_domains AS d WHERE d.hostname = link.domain AND d.workspace_id = link.workspace_id AND d.status <> ?)", models.LinkDomainActive).
		Order("link.id ASC")
	if lock {
		query = query.For("NO KEY UPDATE OF link")
	}
	if err := query.Scan(ctx); err != nil {
		return nil, fmt.Errorf("read tracked links: %w", err)
	}
	stored := make(map[string]models.TrackedLink, len(rows))
	for _, row := range rows {
		stored[row.ID] = row
	}
	return stored, nil
}

// Route is what an approval pins about one tracked link.
type Route struct {
	AccountID       string                     `json:"account_id"`
	SourcePosition  int                        `json:"source_position"`
	Start           int                        `json:"start"`
	End             int                        `json:"end"`
	LinkID          string                     `json:"link_id"`
	ShortURL        string                     `json:"short_url"`
	Destination     string                     `json:"destination"`
	NextDestination string                     `json:"next_destination,omitempty"`
	SwitchAt        *time.Time                 `json:"switch_at,omitempty"`
	Targets         []models.TrackedLinkTarget `json:"targets,omitempty"`
}

// Routes returns every account's tracked text ranges with the destinations
// their links open now, in authored order.
func Routes(ctx context.Context, db bun.IDB, workspaceID, publicationID string) (map[string][]Route, error) {
	var canonical []models.PublicationSegment
	if err := db.NewSelect().Model(&canonical).Where("publication_id = ?", publicationID).
		Order("position ASC").Scan(ctx); err != nil {
		return nil, fmt.Errorf("read tracked sources: %w", err)
	}
	routes := map[string][]Route{}
	if !publicationsource.HasTrackedLinks(canonical) {
		return routes, nil
	}
	var flat []Route
	var ids []string
	for _, source := range canonical {
		links, err := publicationsource.AllTrackedLinks(source)
		if err != nil {
			return nil, errors.Join(ErrUnavailable, err)
		}
		for _, link := range links {
			flat = append(flat, Route{AccountID: link.AccountID, SourcePosition: source.Position, Start: link.Start, End: link.End, LinkID: link.LinkID, ShortURL: link.ShortURL})
			ids = append(ids, link.LinkID)
		}
	}
	if len(flat) == 0 {
		return routes, nil
	}
	stored, err := loadLinks(ctx, db, workspaceID, unique(ids), false)
	if err != nil {
		return nil, err
	}
	for _, route := range flat {
		if row, found := stored[route.LinkID]; found {
			route.Destination, route.NextDestination, route.Targets = row.Destination, row.NextDestination, row.Targets
			if row.SwitchAt != nil {
				at := row.SwitchAt.UTC()
				route.SwitchAt = &at
			}
		}
		routes[route.AccountID] = append(routes[route.AccountID], route)
	}
	return routes, nil
}

func linkIDs(uses []use) []string {
	ids := make([]string, 0, len(uses))
	for _, item := range uses {
		ids = append(ids, item.link.LinkID)
	}
	return unique(ids)
}

func unique(values []string) []string {
	values = slices.Clone(values)
	slices.Sort(values)
	return slices.Compact(values)
}
