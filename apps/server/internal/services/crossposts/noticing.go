package crossposts

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/ownpostidentity"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

const (
	sourceBatch = 50
	// Reads at once, in total and on one server.
	maxReads       = 8
	maxServerReads = 4
	// A read that never comes back is repeated after this time.
	sourceLease = 5 * time.Minute

	activePace = 3 * time.Minute
	quietPace  = 10 * time.Minute
	silentPace = 30 * time.Minute

	reconnectPoll  = 5 * time.Minute
	budgetPoll     = time.Hour
	noAccessPoll   = 30 * time.Minute
	maxOutageDelay = time.Hour
	// Shorter outages pass without a word to people.
	outageShownAfter = 3

	// tooLate is the age from which a noticed post is no longer copied.
	tooLate       = 24 * time.Hour
	excerptLength = 280
)

const (
	reasonTooLate = "Noticed too late"
	reasonQuote   = "Quotes another post, which would be missing in a copy."
)

type watched struct {
	source  models.CrosspostSource
	account models.SocialAccount
	rules   []models.CrosspostRule
}

// Sweep reads the accounts that are due, a few at a time. No transaction and
// no connection is held while a network answers.
func (s *Service) Sweep(ctx context.Context) error {
	stop := s.now().Add(s.sweepBudget)
	access := newAccessCheck(s.db)
	var failures error
	for s.now().Before(stop) {
		batch, err := s.claimSources(ctx)
		if err != nil {
			return errors.Join(failures, err)
		}
		if len(batch) == 0 {
			break
		}
		var ready []watched
		for _, entry := range batch {
			allowed, err := s.copyable(ctx, access, &entry)
			if err == nil && !allowed {
				err = s.saveSource(ctx, s.db, entry.source, sourceUpdate{next: s.now().Add(noAccessPoll), keep: true})
			}
			if err != nil {
				failures = errors.Join(failures, fmt.Errorf("watch account %s: %w", entry.source.SocialAccountID, err))
			} else if allowed {
				ready = append(ready, entry)
			}
		}
		failures = errors.Join(failures, s.noticeAll(ctx, ready))
		if len(batch) < sourceBatch {
			break
		}
	}
	return failures
}

func (s *Service) noticeAll(ctx context.Context, entries []watched) error {
	var group errgroup.Group
	group.SetLimit(maxReads)
	servers := map[string]chan struct{}{}
	for _, entry := range entries {
		if servers[serverOf(entry.account)] == nil {
			servers[serverOf(entry.account)] = make(chan struct{}, maxServerReads)
		}
	}
	var lock sync.Mutex
	var failures error
	for _, entry := range entries {
		group.Go(func() error {
			slot := servers[serverOf(entry.account)]
			slot <- struct{}{}
			defer func() { <-slot }()
			if err := s.notice(ctx, entry); err != nil {
				lock.Lock()
				defer lock.Unlock()
				failures = errors.Join(failures, fmt.Errorf("watch account %s: %w", entry.account.ID, err))
			}
			return nil
		})
	}
	_ = group.Wait()
	return failures
}

func serverOf(account models.SocialAccount) string {
	if account.PublishingConnectionID != "" {
		return account.PublishingBackend
	}
	return account.Platform + " " + platform.CanonicalServerURL(account.InstanceURL)
}

// claimSources takes due accounts and moves them on by the lease, so another
// worker leaves them alone and a crash only delays them.
func (s *Service) claimSources(ctx context.Context) ([]watched, error) {
	now := s.now()
	var sources []models.CrosspostSource
	if err := s.db.NewRaw(`UPDATE crosspost_sources AS source SET next_check_at = ?
		WHERE source.social_account_id IN (
			SELECT due.social_account_id FROM crosspost_sources AS due WHERE due.next_check_at <= ?
			ORDER BY due.next_check_at LIMIT ? FOR UPDATE SKIP LOCKED)
		RETURNING source.social_account_id, source.workspace_id, source.position, source.since, source.next_check_at, source.not_before,
			source.last_checked_at, source.last_post_at, source.state, source.state_message, source.failures, source.refused_connection, source.created_at`,
		now.Add(sourceLease).Truncate(time.Microsecond), now, sourceBatch).Scan(ctx, &sources); err != nil {
		return nil, fmt.Errorf("claim watched accounts: %w", err)
	}
	if len(sources) == 0 {
		return nil, nil
	}
	ids := make([]string, len(sources))
	for i, source := range sources {
		ids[i] = source.SocialAccountID
	}
	accounts, err := s.loadAccounts(ctx, s.db, ids)
	if err != nil {
		return nil, err
	}
	var rules []models.CrosspostRule
	if err := s.db.NewSelect().Model(&rules).Where("origin_account_id IN (?) AND enabled", bun.List(ids)).Order("created_at", "id").Scan(ctx); err != nil {
		return nil, fmt.Errorf("load rules of watched accounts: %w", err)
	}
	batch := make([]watched, len(sources))
	for i, source := range sources {
		batch[i] = watched{source: source, account: accounts[source.SocialAccountID]}
		for _, rule := range rules {
			if rule.OriginAccountID == source.SocialAccountID {
				batch[i].rules = append(batch[i].rules, rule)
			}
		}
	}
	return batch, nil
}

// copyable keeps the rules whose person may still copy posts. Without one
// there is no reason to ask the network, nor to pay for its answer.
func (s *Service) copyable(ctx context.Context, access *accessCheck, entry *watched) (bool, error) {
	rules := entry.rules[:0:0]
	for _, rule := range entry.rules {
		refusal, err := access.refusal(ctx, rule.Authority)
		if err != nil {
			return false, err
		}
		if refusal == "" {
			rules = append(rules, rule)
		}
	}
	entry.rules = rules
	return len(rules) > 0, nil
}

// sourceUpdate is what one check learned about a watched account.
type sourceUpdate struct {
	next      time.Time
	notBefore time.Time
	// keep leaves everything but the next check as it was.
	keep     bool
	position string
	lastPost time.Time
	state    string
	message  string
	failures int
	refused  string
}

// saveSource stores the outcome of a check. A "Check now" that arrived during
// the read keeps its time.
func (s *Service) saveSource(ctx context.Context, db bun.IDB, source models.CrosspostSource, update sourceUpdate) error {
	query := db.NewUpdate().Model((*models.CrosspostSource)(nil)).
		Set("next_check_at = CASE WHEN next_check_at = ? THEN ? ELSE GREATEST(next_check_at, ?) END", source.NextCheckAt, update.next, notBefore(update)).
		Where("social_account_id = ? AND since = ?", source.SocialAccountID, source.Since)
	if !update.keep {
		query = query.Set("position = ?, state = ?, state_message = ?, failures = ?, refused_connection = ?, last_checked_at = ?",
			update.position, update.state, update.message, update.failures, update.refused, s.now()).
			// Reading a thread may have been told to wait meanwhile.
			Set("not_before = GREATEST(not_before, ?)", bun.NullTime{Time: update.notBefore}).
			Set("last_post_at = GREATEST(last_post_at, ?)", bun.NullTime{Time: update.lastPost})
	}
	if _, err := query.Exec(ctx); err != nil {
		return fmt.Errorf("save watched account: %w", err)
	}
	return nil
}

func notBefore(update sourceUpdate) time.Time {
	if update.notBefore.IsZero() {
		return time.Unix(0, 0).UTC()
	}
	return update.notBefore
}

// networkWait is how long a network wants to be left alone.
func networkWait(limited *platform.NativePostError) time.Duration {
	if limited.RetryAfter <= 0 {
		return 15 * time.Minute
	}
	return limited.RetryAfter
}

// waitsUntil is set while the network of a watched account wants no questions.
func (s *Service) waitsUntil(ctx context.Context, accountID string) (time.Time, error) {
	var until bun.NullTime
	err := s.db.NewSelect().Model((*models.CrosspostSource)(nil)).Column("not_before").
		Where("social_account_id = ? AND not_before > ?", accountID, s.now()).Scan(ctx, &until)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, fmt.Errorf("load waiting time of an account: %w", err)
	}
	return until.Time, nil
}

// leaveAlone makes every later read of a watched account wait.
func (s *Service) leaveAlone(ctx context.Context, accountID string, until time.Time) error {
	if _, err := s.db.NewUpdate().Model((*models.CrosspostSource)(nil)).
		Set("not_before = GREATEST(not_before, ?), next_check_at = GREATEST(next_check_at, ?)", until, until).
		Where("social_account_id = ?", accountID).Exec(ctx); err != nil {
		return fmt.Errorf("save waiting time of an account: %w", err)
	}
	return nil
}

// notice reads one account and records its new posts.
func (s *Service) notice(ctx context.Context, entry watched) error {
	source, now := entry.source, s.now()
	if source.State == models.CrosspostSourceReconnect {
		mark, err := s.connectionMark(ctx, entry.account)
		if err != nil {
			return err
		}
		if mark == source.RefusedConnection {
			return s.saveSource(ctx, s.db, source, sourceUpdate{next: now.Add(reconnectPoll), keep: true})
		}
	}
	page, err := s.read(ctx, entry.account, meteredListPosts, listCost, func(reader platform.AuthoredPostReader, token string, input platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
		input.Position, input.Since = source.Position, source.Since
		return reader.ListAuthoredPosts(ctx, token, input)
	})
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return s.noticeFailure(ctx, entry, err)
	}
	return s.record(ctx, entry, page)
}

// connectionMark changes when a person connects the account again. A
// connection through another service has no such sign, so its mark changes a
// few times a day and the network is asked again then.
func (s *Service) connectionMark(ctx context.Context, account models.SocialAccount) (string, error) {
	if account.OAuthGrantID == "" {
		return fmt.Sprintf("%t %s", account.IsActive, s.now().Truncate(6*time.Hour).Format(time.RFC3339)), nil
	}
	var consentedAt, revokedAt bun.NullTime
	err := s.db.NewSelect().Model((*models.OAuthGrant)(nil)).Column("consented_at", "revoked_at").
		Where("id = ?", account.OAuthGrantID).Scan(ctx, &consentedAt, &revokedAt)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("load account connection: %w", err)
	}
	return fmt.Sprintf("%t %s %s %d %t", account.IsActive, account.OAuthGrantID, account.GrantedScopes, consentedAt.UnixMicro(), revokedAt.IsZero()), nil
}

func (s *Service) noticeFailure(ctx context.Context, entry watched, readErr error) error {
	source, now := entry.source, s.now()
	name := capabilities.ProviderDisplayName(entry.account.Platform)
	update := sourceUpdate{position: source.Position, state: source.State, message: source.StateMessage, failures: source.Failures}
	var known *platform.NativePostError
	status := platform.NativePostFailed
	if errors.As(readErr, &known) {
		status = known.Status
	}
	switch {
	case errors.Is(readErr, errBudgetUsed):
		update.state, update.message, update.next = models.CrosspostSourcePaused, budgetSentence(now), now.Add(budgetPoll)
	case status == platform.NativePostPermissionRequired:
		mark, err := s.connectionMark(ctx, entry.account)
		if err != nil {
			return err
		}
		update.state, update.message, update.refused = models.CrosspostSourceReconnect, reconnectSentence(entry.account), mark
		update.next = now.Add(reconnectPoll)
		return s.askToReconnect(ctx, entry, update)
	case status == platform.NativePostRateLimited:
		update.next = now.Add(networkWait(known))
		update.notBefore = update.next
	case status == platform.NativePostCostLimited:
		update.state, update.next = models.CrosspostSourcePaused, now.Add(budgetPoll)
		update.message = name + " does not answer right now, because OpenPost's API credits there are used up. Copying continues by itself."
	case status == platform.NativePostUnsupported:
		update.state, update.next = models.CrosspostSourcePaused, now.Add(budgetPoll)
		update.message = s.origin(ctx, entry.account, true).Unavailable
	default:
		update.failures++
		update.next = now.Add(min(maxOutageDelay, activePace<<min(update.failures-1, 5)))
		if update.failures >= outageShownAfter {
			update.state = models.CrosspostSourcePaused
			update.message = name + " is not answering. OpenPost keeps trying."
		}
	}
	slog.InfoContext(ctx, "New posts could not be read", "account_id", entry.account.ID, "platform", entry.account.Platform, "status", status, "failures", update.failures)
	return s.saveSource(ctx, s.db, source, update)
}

// askToReconnect stops reading and tells the people who can reconnect the
// account, once per broken connection. An account another check already
// reported, or one a person disconnected, needs no second notice.
func (s *Service) askToReconnect(ctx context.Context, entry watched, update sourceUpdate) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := s.saveSource(ctx, tx, entry.source, update); err != nil {
			return err
		}
		if s.notifications == nil || entry.source.State == models.CrosspostSourceReconnect || !entry.account.IsActive {
			return nil
		}
		account := entry.account
		err := tx.NewUpdate().Model((*models.SocialAccount)(nil)).
			Set("credential_failure_generation = credential_failure_generation + 1").
			Where("id = ? AND is_active AND COALESCE(preflight_failure, '') IN ('', 'unknown', 'unsupported')", account.ID).
			Returning("credential_failure_generation").Scan(ctx, &account.CredentialFailureGeneration)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		recipients, err := notifications.AccountCredentialFailureRecipients(ctx, tx, &account)
		if err != nil {
			return err
		}
		for _, recipient := range recipients {
			outcome, err := notifications.NewAccountCredentialFailureOutcome(notifications.AccountCredentialFailureFacts{
				RecipientUserID: recipient, WorkspaceID: account.WorkspaceID, AccountID: account.ID,
				Generation: account.CredentialFailureGeneration, Provider: account.Platform,
				AccountLabel: textutil.FirstNonEmpty(account.AccountUsername, account.AccountID, account.Platform),
			})
			if err != nil {
				return err
			}
			if err := s.notifications.RecordWithDB(ctx, tx, outcome); err != nil {
				return err
			}
		}
		return nil
	})
}

// record stores the new posts and the position after them in one step.
func (s *Service) record(ctx context.Context, entry watched, page platform.AuthoredPostPage) error {
	source, account, now := entry.source, entry.account, s.now()
	support := s.support(ctx, account)
	quiet := threadQuiet(support)

	lastPost := source.LastPostAt
	for _, post := range page.Posts {
		if post.CreatedAt.After(lastPost) {
			lastPost = post.CreatedAt
		}
	}
	posts, err := s.unseen(ctx, entry, page.Posts)
	if err != nil {
		return err
	}
	var own ownPosts
	if len(posts) > 0 {
		if own, err = s.loadOwnPosts(ctx, account, oldestOf(posts, now.Add(-tooLate))); err != nil {
			return err
		}
		posts = slices.DeleteFunc(posts, func(post platform.AuthoredPost) bool { return own.published(account.Platform, post.ID, post.Aliases) })
	}

	update := sourceUpdate{position: page.Next, state: models.CrosspostSourceWatching, lastPost: lastPost, next: now.Add(s.interval(source, lastPost, support.MinInterval))}
	if page.More {
		update.next = now.Add(max(support.MinInterval, time.Minute))
	}
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if len(posts) > 0 {
			if err := recordPosts(ctx, tx, account, posts, own, quiet, now); err != nil {
				return err
			}
		}
		return s.saveSource(ctx, tx, source, update)
	})
}

func threadQuiet(support platform.AuthoredPostSupport) time.Duration {
	if support.ThreadQuiet <= 0 {
		return 2 * time.Minute
	}
	return support.ThreadQuiet
}

func (s *Service) interval(source models.CrosspostSource, lastPost time.Time, minimum time.Duration) time.Duration {
	if lastPost.Before(source.Since) {
		lastPost = source.Since
	}
	pace := activePace
	switch idle := s.now().Sub(lastPost); {
	case idle > 30*24*time.Hour:
		pace = silentPace
	case idle > 7*24*time.Hour:
		pace = quietPace
	}
	pace = max(pace, minimum)
	return pace + s.jitter(pace)
}

// unseen drops what no rule wants: answers to other people, reposts, posts
// older than every rule and posts already recorded for each of them. A post
// older than the history may have been recorded and deleted since.
func (s *Service) unseen(ctx context.Context, entry watched, posts []platform.AuthoredPost) ([]platform.AuthoredPost, error) {
	var oldest time.Time
	forgotten := s.now().Add(-dataretention.CrosspostItemRetention)
	for _, rule := range entry.rules {
		if oldest.IsZero() || rule.EnabledAt.Before(oldest) {
			oldest = rule.EnabledAt
		}
	}
	posts = slices.DeleteFunc(slices.Clone(posts), func(post platform.AuthoredPost) bool {
		return post.ID == "" || post.Kind == platform.AuthoredReply || post.Kind == platform.AuthoredRepost ||
			madeBefore(post.CreatedAt, oldest) || post.CreatedAt.Before(forgotten)
	})
	if len(posts) == 0 {
		return nil, nil
	}
	ids := make([]string, len(posts))
	for i, post := range posts {
		ids[i] = post.ID
	}
	var known []string
	if err := s.db.NewSelect().Model((*models.CrosspostItem)(nil)).Column("original_id").
		Where("origin_account_id = ? AND original_id IN (?)", entry.account.ID, bun.List(ids)).
		Group("original_id").Having("COUNT(*) >= ?", len(entry.rules)).Scan(ctx, &known); err != nil {
		return nil, fmt.Errorf("load noticed posts: %w", err)
	}
	return slices.DeleteFunc(posts, func(post platform.AuthoredPost) bool { return slices.Contains(known, post.ID) }), nil
}

// madeBefore compares whole seconds, because some networks give no finer time.
func madeBefore(postedAt, enabledAt time.Time) bool {
	return postedAt.Before(enabledAt.Truncate(time.Second))
}

func continuesThread(post platform.AuthoredPost) bool {
	return post.Kind != platform.AuthoredOriginal && post.RootID != "" && post.RootID != post.ID
}

func recordPosts(ctx context.Context, tx bun.Tx, account models.SocialAccount, posts []platform.AuthoredPost, own ownPosts, quiet time.Duration, now time.Time) error {
	// The rules are read again under a lock: one that was turned off during the
	// read records nothing.
	var rules []models.CrosspostRule
	if err := tx.NewSelect().Model(&rules).Where("origin_account_id = ? AND enabled", account.ID).For("SHARE").Scan(ctx); err != nil {
		return fmt.Errorf("lock rules: %w", err)
	}
	var items []models.CrosspostItem
	for _, rule := range rules {
		for _, post := range posts {
			if item, recorded := newItem(account, rule, post, own, quiet, now); recorded {
				items = append(items, item)
			}
		}
	}
	if len(items) > 0 {
		if _, err := tx.NewInsert().Model(&items).On("CONFLICT (rule_id, original_id) DO NOTHING").Exec(ctx); err != nil {
			return fmt.Errorf("record noticed posts: %w", err)
		}
	}
	for _, post := range posts {
		if !continuesThread(post) {
			continue
		}
		if _, err := tx.NewUpdate().Model((*models.CrosspostItem)(nil)).
			Set("last_part_at = GREATEST(last_part_at, ?)", post.CreatedAt).
			Set("due_at = GREATEST(due_at, ?)", post.CreatedAt.Add(quiet)).
			Set("parts = GREATEST(parts, 2)").
			Where("origin_account_id = ? AND original_id = ?", account.ID, post.RootID).
			Where("state IN (?, ?)", models.CrosspostItemChecking, models.CrosspostItemWaiting).Exec(ctx); err != nil {
			return fmt.Errorf("extend noticed thread: %w", err)
		}
	}
	return nil
}

// newItem is how a post enters the history of a rule. It reports false for
// what the rule does not follow.
func newItem(account models.SocialAccount, rule models.CrosspostRule, post platform.AuthoredPost, own ownPosts, quiet time.Duration, now time.Time) (models.CrosspostItem, bool) {
	item := models.CrosspostItem{
		ID: uuid.NewString(), WorkspaceID: rule.WorkspaceID, RuleID: rule.ID, OriginAccountID: account.ID,
		OriginalID: post.ID, Excerpt: textutil.TruncateRunes(post.Text, excerptLength), TextHash: textHash(post.Text), SourceURL: post.URL,
		PostedAt: post.CreatedAt, LastPartAt: post.CreatedAt, Parts: 1, State: models.CrosspostItemWaiting, CreatedAt: now,
	}
	if madeBefore(post.CreatedAt, rule.EnabledAt) || (rule.OnlyTag != "" && !hasTag(post.Text, rule.OnlyTag)) {
		return item, false
	}
	item.DueAt = dueAt(item, rule, quiet)
	switch {
	case continuesThread(post):
		// A later part only starts an item when it carries the rule's tag.
		if rule.OnlyTag == "" {
			return item, false
		}
		item.OriginalID, item.SourceURL, item.Parts = post.RootID, "", 2
	case post.Kind == platform.AuthoredQuote:
		item.State, item.Reason = models.CrosspostItemSkipped, reasonQuote
		return item, true
	case post.Kind != platform.AuthoredOriginal:
		return item, false
	}
	switch {
	case now.Sub(post.CreatedAt) > tooLate:
		item.State, item.Reason = models.CrosspostItemSkipped, reasonTooLate
	case own.unsettled(post.CreatedAt):
		item.State = models.CrosspostItemChecking
	}
	return item, true
}

// dueAt is when the author is likely finished and the rule's delay has passed.
func dueAt(item models.CrosspostItem, rule models.CrosspostRule, quiet time.Duration) time.Time {
	finished, delayed := item.LastPartAt.Add(quiet), item.PostedAt.Add(time.Duration(rule.DelayMinutes)*time.Minute)
	if delayed.After(finished) {
		return delayed
	}
	return finished
}

// ownPosts tells posts that OpenPost published from those a person made.
type ownPosts struct {
	ids     map[string]struct{}
	pending []ownpostidentity.Window
}

// oldestOf finds the first post made after a time. Older ones are past any doubt.
func oldestOf(posts []platform.AuthoredPost, after time.Time) time.Time {
	oldest := time.Time{}
	for _, post := range posts {
		if post.CreatedAt.IsZero() {
			continue
		}
		if post.CreatedAt.Before(after) {
			return after
		}
		if oldest.IsZero() || post.CreatedAt.Before(oldest) {
			oldest = post.CreatedAt
		}
	}
	return oldest
}

// loadOwnPosts reads unresolved publishing first. A receipt that arrives in
// between is then among the identities. Publishing counts when it can concern
// a post made at oldest or later.
func (s *Service) loadOwnPosts(ctx context.Context, account models.SocialAccount, oldest time.Time) (ownPosts, error) {
	own := ownPosts{ids: map[string]struct{}{}}
	connections := []models.SocialAccount{account}
	if account.AccountID != "" {
		// The same account may be connected twice or in another workspace.
		if err := s.db.NewSelect().Model(&connections).Where("platform = ? AND account_id = ?", account.Platform, account.AccountID).Scan(ctx); err != nil {
			return own, fmt.Errorf("load connections of an account: %w", err)
		}
	}
	connections = slices.DeleteFunc(connections, func(other models.SocialAccount) bool {
		return other.ID != account.ID && !sameIdentity(account, other)
	})
	for _, connection := range connections {
		pending, err := ownpostidentity.UnresolvedWindows(ctx, s.db, connection, oldest, s.now())
		if err != nil {
			return own, err
		}
		own.pending = append(own.pending, pending...)
	}
	for _, connection := range connections {
		ids, err := ownpostidentity.LoadPublishedIDs(ctx, s.db, connection)
		if err != nil {
			return own, err
		}
		maps.Copy(own.ids, ids)
	}
	return own, nil
}

func (own ownPosts) published(platformName, id string, aliases []string) bool {
	return ownpostidentity.MatchesPublished(platformName, id, aliases, own.ids)
}

func (own ownPosts) unsettled(postedAt time.Time) bool {
	return slices.ContainsFunc(own.pending, func(window ownpostidentity.Window) bool { return window.Contains(postedAt) })
}
