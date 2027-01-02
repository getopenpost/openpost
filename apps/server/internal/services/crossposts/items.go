package crossposts

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
	"github.com/openpost/backend/internal/weblink"
	"github.com/uptrace/bun"
)

func (s *Service) Items(ctx context.Context, workspaceID string, actor workspaceaccess.ActorFacts, filter ItemFilter) (CrosspostItemPage, error) {
	page := CrosspostItemPage{Items: []CrosspostItem{}}
	limit := filter.Limit
	if limit < 1 || limit > 50 {
		limit = 20
	}
	query := s.visibleItems(workspaceID, actor).Order("posted_at DESC", "id DESC").Limit(int64(limit) + 1)
	if filter.RuleID != "" {
		query = query.Where("rule_id = ?", filter.RuleID)
	}
	if filter.Cursor != "" {
		postedAt, id, err := readCursor(filter.Cursor)
		if err != nil {
			return page, err
		}
		query = query.Where("(posted_at, id) < (?, ?)", postedAt, id)
	}
	var items []models.CrosspostItem
	if err := query.Scan(ctx, &items); err != nil {
		return page, fmt.Errorf("list noticed posts: %w", err)
	}
	if len(items) > limit {
		items = items[:limit]
		last := items[limit-1]
		page.NextCursor = base64.RawURLEncoding.EncodeToString([]byte(last.PostedAt.UTC().Format(time.RFC3339Nano) + " " + last.ID))
	}
	destinations, err := s.itemDestinations(ctx, items)
	if err != nil {
		return page, err
	}
	for _, item := range items {
		page.Items = append(page.Items, itemResponse(item, destinations[item.ID]))
	}
	return page, nil
}

func readCursor(cursor string) (time.Time, string, error) {
	invalid := &InputError{Message: "This page link is no longer valid. Reload the list."}
	raw, err := base64.RawURLEncoding.DecodeString(cursor)
	if err != nil {
		return time.Time{}, "", invalid
	}
	at, id, found := strings.Cut(string(raw), " ")
	postedAt, err := time.Parse(time.RFC3339Nano, at)
	if err != nil || !found || id == "" {
		return time.Time{}, "", invalid
	}
	return postedAt, id, nil
}

// visibleItems leaves out posts of rules and accounts the actor was not given,
// and posts that may turn out to be OpenPost's own.
func (s *Service) visibleItems(workspaceID string, actor workspaceaccess.ActorFacts) *bun.SelectQuery {
	condition, args := seesRule(actor, "crosspost_item.rule_id")
	return s.db.NewSelect().Model((*models.CrosspostItem)(nil)).
		Where("workspace_id = ? AND state <> ?", workspaceID, models.CrosspostItemChecking).
		Where(condition, args...).
		Where("NOT EXISTS (SELECT 1 FROM crosspost_item_destinations AS got WHERE got.item_id = crosspost_item.id AND NOT ?)", externalapps.SeesAccount(actor, "got.social_account_id"))
}

type destinationRow struct {
	ItemID          string       `bun:"item_id"`
	AccountID       string       `bun:"account_id"`
	Reason          string       `bun:"reason"`
	HasPost         bool         `bun:"has_post"`
	Claimed         bool         `bun:"claimed"`
	Automatic       bool         `bun:"automatic"`
	OnItsWay        bool         `bun:"on_its_way"`
	PublicationID   string       `bun:"publication_id"`
	RenditionStatus string       `bun:"rendition_status"`
	ErrorCode       string       `bun:"error_code"`
	ErrorMessage    string       `bun:"error_message"`
	ExternalURL     weblink.Link `bun:"external_url"`
}

// itemDestinations reads each outcome from the post that carries the copy. The
// history keeps no status of its own that could disagree with it.
func (s *Service) itemDestinations(ctx context.Context, items []models.CrosspostItem) (map[string][]destinationRow, error) {
	if len(items) == 0 {
		return nil, nil
	}
	ids := make([]string, len(items))
	for i, item := range items {
		ids[i] = item.ID
	}
	var rows []destinationRow
	if err := s.db.NewRaw(`SELECT destination.item_id, destination.social_account_id AS account_id, destination.reason, destination.has_post,
			copy.item_id IS NOT NULL AS claimed, COALESCE(copy.automatic, FALSE) AS automatic, item.state = 'copying' AS on_its_way, COALESCE(copy.publication_id, '') AS publication_id,
			COALESCE(rendition.status, '') AS rendition_status, COALESCE(rendition.error_code, '') AS error_code, COALESCE(rendition.error_message, '') AS error_message,
			CASE WHEN rendition.remote_unavailable_at IS NULL THEN COALESCE(rendition.external_url, '') ELSE '' END AS external_url
		FROM crosspost_item_destinations AS destination
		JOIN crosspost_items AS item ON item.id = destination.item_id
		LEFT JOIN crosspost_copies AS copy ON copy.item_id = destination.item_id AND copy.destination_account_id = destination.social_account_id
		LEFT JOIN LATERAL (SELECT r.status, r.error_code, r.error_message, r.external_url, r.remote_unavailable_at FROM renditions AS r
			WHERE r.publication_id = copy.publication_id AND r.social_account_id = copy.destination_account_id ORDER BY r.position LIMIT 1) AS rendition ON TRUE
		WHERE destination.item_id IN (?) ORDER BY destination.item_id, destination.position, destination.social_account_id`, bun.List(ids)).Scan(ctx, &rows); err != nil {
		return nil, fmt.Errorf("load outcomes of noticed posts: %w", err)
	}
	result := map[string][]destinationRow{}
	for _, row := range rows {
		result[row.ItemID] = append(result[row.ItemID], row)
	}
	return result, nil
}

func (row destinationRow) response() CrosspostItemDestination {
	result := CrosspostItemDestination{AccountID: row.AccountID, PublicationID: row.PublicationID, State: "skipped", Reason: row.Reason}
	switch {
	case !row.Claimed:
	case row.PublicationID == "":
		result.Reason = reasonPostDeleted
	case row.RenditionStatus == "":
		result.PublicationID, result.Reason = "", "This account was removed from the post."
	case row.RenditionStatus == models.RenditionStatusPublished:
		result.State, result.Reason, result.URL = "copied", "", row.ExternalURL
	case row.RenditionStatus == models.RenditionStatusFailed && row.ErrorCode == deliveryfailure.CodeUnconfirmed:
		// It may be live, so only a person who looked can decide.
		result.State, result.Reason = "ask", row.ErrorMessage
	case row.RenditionStatus == models.RenditionStatusFailed:
		result.State, result.Reason = "failed", row.ErrorMessage
	case row.RenditionStatus == models.RenditionStatusScheduled, row.RenditionStatus == models.RenditionStatusPublishing:
		result.State, result.Reason = "scheduled", ""
	case row.Automatic && row.OnItsWay:
		result.State, result.Reason = "waiting", ""
	case row.Automatic:
		// Someone took it out of the queue, so it will not go out by itself.
		result.State, result.Reason = "ask", "This copy was stopped before it went out."
	default:
		result.State = "ask"
	}
	return result
}

func itemResponse(item models.CrosspostItem, rows []destinationRow) CrosspostItem {
	response := CrosspostItem{
		ID: item.ID, RuleID: item.RuleID, OriginAccountID: item.OriginAccountID, Text: item.Excerpt, SourceURL: item.SourceURL,
		PostedAt: formatTime(item.PostedAt), Parts: item.Parts, Reason: item.Reason, Destinations: []CrosspostItemDestination{},
	}
	counts, missing := map[string]int{}, 0
	for _, row := range rows {
		destination := row.response()
		response.Destinations = append(response.Destinations, destination)
		counts[destination.State]++
		if destination.State == "failed" || (destination.State == "skipped" && !row.HasPost) {
			missing++
		}
	}
	response.State = itemState(item, counts, missing)
	if response.State != "skipped" && response.State != "failed" {
		response.Reason = ""
	} else if response.Reason == "" && len(response.Destinations) > 0 {
		response.Reason = sharedReason(response.Destinations)
	}
	return response
}

// itemState sums up what became of the copies, the open decision first.
func itemState(item models.CrosspostItem, counts map[string]int, missing int) string {
	switch {
	case item.State == models.CrosspostItemWaiting, item.State == models.CrosspostItemCopying:
		return "waiting"
	// A draft someone made later from a skipped post counts like any other.
	case counts["ask"] > 0:
		return "ask"
	case counts["scheduled"] > 0, counts["waiting"] > 0:
		return "scheduled"
	case counts["copied"] > 0 && missing > 0:
		return "partly"
	case counts["copied"] > 0:
		return "copied"
	case counts["failed"] > 0:
		return "failed"
	}
	return "skipped"
}

// sharedReason is the reason every account has in common.
func sharedReason(destinations []CrosspostItemDestination) string {
	for _, destination := range destinations {
		if destination.Reason != destinations[0].Reason {
			return ""
		}
	}
	return destinations[0].Reason
}

// Draft prepares the present version of a post for the accounts that did not
// get it. The one copy per account counts here too.
func (s *Service) Draft(ctx context.Context, workspaceID, itemID string, actor workspaceaccess.ActorFacts) (string, error) {
	authority, err := s.authority(ctx, workspaceID, actor, workspaceaccess.LevelEdit)
	if err != nil {
		return "", err
	}
	var items []models.CrosspostItem
	if err := s.visibleItems(workspaceID, actor).Where("id = ?", itemID).Scan(ctx, &items); err != nil {
		return "", fmt.Errorf("load noticed post: %w", err)
	}
	if len(items) == 0 {
		return "", ErrNotFound
	}
	item := items[0]
	if item.State == models.CrosspostItemWaiting || item.State == models.CrosspostItemCopying {
		return "", &InputError{Message: "OpenPost is still working on this post. Try again in a few minutes."}
	}
	rows, err := s.itemDestinations(ctx, items)
	if err != nil {
		return "", err
	}
	if existing := openPost(rows[item.ID]); existing != "" {
		return existing, nil
	}
	missing, err := s.missingAccounts(ctx, item, rows[item.ID])
	if err != nil {
		return "", err
	}
	if len(missing) == 0 {
		return "", &InputError{Message: "Every account already has this post."}
	}
	return s.draftFor(ctx, item, authority, missing)
}

// openPost finds the post that already carries a copy waiting for a person.
func openPost(rows []destinationRow) string {
	for _, state := range []string{"ask", "failed"} {
		for _, row := range rows {
			if response := row.response(); response.State == state && response.PublicationID != "" {
				return response.PublicationID
			}
		}
	}
	return ""
}

// missingAccounts are the connected accounts of the rule that never had a copy.
func (s *Service) missingAccounts(ctx context.Context, item models.CrosspostItem, rows []destinationRow) ([]outcome, error) {
	destinations, err := loadDestinations(ctx, s.db, []string{item.RuleID})
	if err != nil || len(destinations[item.RuleID]) == 0 {
		return nil, err
	}
	ids := slices.DeleteFunc(destinations[item.RuleID], func(id string) bool {
		return slices.ContainsFunc(rows, func(row destinationRow) bool { return row.AccountID == id && row.HasPost })
	})
	var taken []string
	if err := s.db.NewSelect().Model((*models.CrosspostCopy)(nil)).Column("destination_account_id").
		Where("origin_account_id = ? AND original_id = ?", item.OriginAccountID, item.OriginalID).Scan(ctx, &taken); err != nil {
		return nil, fmt.Errorf("load copies: %w", err)
	}
	ids = slices.DeleteFunc(ids, func(id string) bool { return slices.Contains(taken, id) })
	if len(ids) == 0 {
		return nil, nil
	}
	accounts, err := s.loadAccounts(ctx, s.db, ids)
	if err != nil {
		return nil, err
	}
	var missing []outcome
	for _, id := range ids {
		if account := accounts[id]; account.IsActive {
			missing = append(missing, outcome{account: account})
		}
	}
	return missing, nil
}

func (s *Service) draftFor(ctx context.Context, item models.CrosspostItem, authority workspaceaccess.StoredAuthority, missing []outcome) (string, error) {
	if s.posts == nil {
		return "", errors.New("copying posts has no owner of publications")
	}
	job := work{item: item, authority: authority}
	accounts, err := s.loadAccounts(ctx, s.db, []string{item.OriginAccountID})
	if err != nil {
		return "", err
	}
	job.origin = accounts[item.OriginAccountID]
	thread, err := s.present(ctx, job.origin, item.OriginalID)
	if err != nil {
		return "", draftError(err)
	}
	parts, err := s.draftParts(ctx, &job, thread)
	if err != nil {
		return "", err
	}
	// Files that cannot be downloaded are left for the person to add.
	job.item.Attempts = downloadTries
	media, _, err := s.importMedia(ctx, &job, parts)
	if err != nil {
		return "", err
	}
	warning, sensitive := "", false
	for _, post := range thread {
		warning, sensitive = textutil.FirstNonEmpty(warning, post.ContentWarning), sensitive || post.Sensitive
	}
	for i := range missing {
		missing[i].settings, _ = networkOf(missing[i].account).markings(parts, warning, sensitive)
	}
	post, err := copyPost(parts, missing, len(parts), media)
	if err != nil {
		return "", err
	}
	ids, err := s.posts.Create(ctx, authority, item.ID+":draft:"+accountKey(missing), []CopyPost{post}, nil, func(ctx context.Context, tx bun.Tx, publicationIDs []string) error {
		if err := s.claimCopies(ctx, tx, item, job.origin, publicationIDs[0], missing); err != nil {
			return err
		}
		return s.saveReasons(ctx, tx, item.ID, missing)
	})
	if err != nil {
		return "", draftError(err)
	}
	return ids[0], nil
}

// draftError puts what a person can act on into words.
func draftError(err error) error {
	var later *postpone
	var refused *Refusal
	switch {
	case errors.Is(err, platform.ErrAuthoredPostGone):
		return &InputError{Message: "The original was deleted, so there is nothing to copy."}
	case errors.As(err, &later):
		return &InputError{Message: "OpenPost cannot read the original right now. Try again later."}
	case errors.Is(err, errClaimed):
		return &InputError{Message: "Someone just prepared this draft. Reload the list."}
	case errors.As(err, &refused):
		return &InputError{Message: refused.Message}
	}
	return err
}

func accountKey(group []outcome) string {
	ids := make([]string, len(group))
	for i, each := range group {
		ids[i] = each.account.ID
	}
	slices.Sort(ids)
	return strings.Join(ids, ",")
}

func (s *Service) claimCopies(ctx context.Context, tx bun.Tx, item models.CrosspostItem, origin models.SocialAccount, publicationID string, group []outcome) error {
	copies := make([]models.CrosspostCopy, len(group))
	for i, each := range group {
		copies[i] = newCopy(item, origin, each.account, publicationID, false, s.now())
	}
	return insertCopies(ctx, tx, copies)
}

func newCopy(item models.CrosspostItem, origin, account models.SocialAccount, publicationID string, automatic bool, now time.Time) models.CrosspostCopy {
	return models.CrosspostCopy{
		OriginAccountID: item.OriginAccountID, OriginalID: item.OriginalID, DestinationAccountID: account.ID,
		OriginIdentity: networkIdentity(origin), DestinationIdentity: networkIdentity(account),
		WorkspaceID: item.WorkspaceID, ItemID: item.ID, PublicationID: publicationID, Automatic: automatic, CreatedAt: now,
	}
}

// insertCopies fails as a whole when one of the accounts already has its copy,
// or gets one from another rule that leads to the same account. Everyone takes
// the accounts in one order, so two workers wait for each other only once.
func insertCopies(ctx context.Context, tx bun.Tx, copies []models.CrosspostCopy) error {
	slices.SortFunc(copies, func(a, b models.CrosspostCopy) int {
		return strings.Compare(a.DestinationIdentity, b.DestinationIdentity)
	})
	result, err := tx.NewInsert().Model(&copies).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return fmt.Errorf("claim copies: %w", err)
	}
	if written, err := result.RowsAffected(); err != nil || int(written) != len(copies) {
		return errors.Join(errClaimed, err)
	}
	ids := make([]string, len(copies))
	for i, copy := range copies {
		ids[i] = copy.PublicationID
	}
	return rememberRevisions(ctx, tx, ids...)
}

// rememberRevisions notes posts as OpenPost just wrote them.
func rememberRevisions(ctx context.Context, tx bun.Tx, publicationIDs ...string) error {
	if _, err := tx.NewRaw(`UPDATE crosspost_copies AS copy SET publication_revision = post.revision
		FROM publications AS post WHERE post.id = copy.publication_id AND post.id IN (?)`, bun.List(publicationIDs)).Exec(ctx); err != nil {
		return fmt.Errorf("remember written posts: %w", err)
	}
	return nil
}
