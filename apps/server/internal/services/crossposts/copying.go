package crossposts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

const (
	// A worker that stops in the middle leaves the post to another one after this.
	itemLease = 15 * time.Minute
	// Workspaces whose posts are copied at the same time.
	maxCopies = 4
	// A thread that still grows after this time is left to its author.
	growthLimit = 30 * time.Minute
	// downloadTries and checkTries bound what may fix itself. After that a
	// person decides.
	downloadTries = 3
	checkTries    = 20
	deliverTries  = 30

	sameTextWindow = 48 * time.Hour
	sameTextLength = 20
)

const (
	reasonDeleted     = "You deleted it before it was copied."
	reasonNotPublic   = "Only public posts are copied."
	reasonNoCopy      = "Marked with #nocopy."
	reasonPhrase      = "Contains your phrase for posts that stay put."
	reasonUnsure      = "OpenPost could not tell whether it published this post itself."
	reasonGrowing     = "The thread was still growing after 30 minutes. Add what is missing, then publish."
	reasonPoll        = "Has a poll, which would be missing in a copy."
	reasonPartQuote   = "Part of the thread quotes another post, which would be missing in a copy."
	reasonOtherRule   = "Another rule already copied it there."
	reasonSameText    = "Already posted there"
	reasonOnItsWay    = "Already on its way there"
	reasonInactive    = "This account is disconnected."
	reasonTakenOut    = "You took this account out of the rule."
	reasonPostDeleted = "Its post was deleted in OpenPost."
	reasonEmpty       = "Nothing is left of this post without its hashtag."
	reasonUnchecked   = "OpenPost could not finish checking this post."
)

var (
	errClaimed = errors.New("an account already has a copy of this post")
	errRuleOff = errors.New("the rule was turned off")
)

// postpone is an answer that may be different later.
type postpone struct {
	until time.Time
	// state is set when people should see something else meanwhile.
	state string
	// tries counts toward the bounds above.
	tries bool
	cause error
}

func (p *postpone) Error() string {
	if p.cause != nil {
		return p.cause.Error()
	}
	return "the post is not ready to be copied"
}

func (p *postpone) Unwrap() error { return p.cause }

// work is one noticed post with everything its decision needs.
type work struct {
	item      models.CrosspostItem
	rule      models.CrosspostRule
	origin    models.SocialAccount
	authority workspaceaccess.StoredAuthority
}

// CopyDue decides about the posts whose authors are finished and hands the
// copies to the owner of publications. One post that fails never holds up the
// next. The posts of a workspace go one after another, because each decision
// looks at what the workspace just sent. Workspaces do not wait for each other.
func (s *Service) CopyDue(ctx context.Context) error {
	if s.posts == nil {
		return errors.New("copying posts has no owner of publications")
	}
	var (
		stop     = s.now().Add(s.sweepBudget)
		runners  sync.WaitGroup
		lock     sync.Mutex
		busy     = map[string]bool{}
		failures error
	)
	next := func() (models.CrosspostItem, bool) {
		lock.Lock()
		defer lock.Unlock()
		item, found, err := s.claimItem(ctx, slices.AppendSeq([]string{}, maps.Keys(busy)))
		failures = errors.Join(failures, err)
		if found {
			busy[item.WorkspaceID] = true
		}
		return item, found
	}
	for range maxCopies {
		runners.Go(func() {
			for s.now().Before(stop) {
				item, found := next()
				if !found {
					return
				}
				err := s.copyItem(ctx, item)
				lock.Lock()
				delete(busy, item.WorkspaceID)
				if err != nil {
					failures = errors.Join(failures, fmt.Errorf("copy noticed post %s: %w", item.ID, err))
				}
				lock.Unlock()
			}
		})
	}
	runners.Wait()
	return failures
}

func (s *Service) claimItem(ctx context.Context, busy []string) (models.CrosspostItem, bool, error) {
	now := s.now()
	var item models.CrosspostItem
	err := s.db.NewRaw(`UPDATE crosspost_items AS item SET leased_until = ? WHERE item.id = (
			SELECT due.id FROM crosspost_items AS due
			WHERE due.state IN ('checking', 'waiting', 'copying') AND due.due_at <= ? AND (due.leased_until IS NULL OR due.leased_until <= ?)
				AND due.workspace_id <> ALL(?)
			ORDER BY due.due_at LIMIT 1 FOR UPDATE SKIP LOCKED)
		RETURNING item.id, item.workspace_id, item.rule_id, item.origin_account_id, item.original_id, item.excerpt, item.source_url, item.posted_at,
			item.last_part_at, item.parts, item.state, item.reason, item.due_at, item.leased_until, item.attempts, item.created_at`,
		now.Add(itemLease), now, now, pgdialect.Array(busy)).Scan(ctx, &item)
	if errors.Is(err, sql.ErrNoRows) {
		return item, false, nil
	}
	if err != nil {
		return item, false, fmt.Errorf("claim noticed post: %w", err)
	}
	return item, true, nil
}

func (s *Service) copyItem(ctx context.Context, item models.CrosspostItem) error {
	err := s.advance(ctx, &item)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	var later *postpone
	if !errors.As(err, &later) {
		// Anything unexpected is tried again, less and less often.
		later = &postpone{until: s.now().Add(min(time.Minute<<min(item.Attempts, 6), time.Hour)), tries: true, cause: err}
	}
	query := s.db.NewUpdate().Model((*models.CrosspostItem)(nil)).
		Set("due_at = ?, leased_until = NULL", later.until).
		Where("id = ? AND state IN ('checking', 'waiting', 'copying')", item.ID)
	if later.state != "" {
		query = query.Set("state = ?", later.state)
	}
	if later.tries {
		query = query.Set("attempts = attempts + 1")
	}
	if _, saveErr := query.Exec(ctx); saveErr != nil {
		return errors.Join(later.cause, saveErr)
	}
	return later.cause
}

// advance takes one post as far as it goes now. Every step is stored before
// the next one starts, so after a crash it continues where it stopped.
func (s *Service) advance(ctx context.Context, item *models.CrosspostItem) error {
	started := item.State == models.CrosspostItemCopying
	job := work{}
	if err := s.db.NewSelect().Model(&job.rule).Where("id = ?", item.RuleID).Scan(ctx); err != nil {
		return err
	}
	if !started {
		if reason := s.tooLateToStart(*item, job.rule); reason != "" {
			return s.finishSkipped(ctx, item, reason)
		}
	} else if !job.rule.Enabled {
		return s.stop(ctx, item, reasonRuleOff)
	}
	refusal, err := newAccessCheck(s.db).refusal(ctx, job.rule.Authority)
	if err != nil {
		return err
	}
	if started && refusal == "" && item.Attempts >= deliverTries {
		refusal = reasonUnchecked
	}
	if refusal != "" {
		return s.stop(ctx, item, refusal)
	}
	if job.authority, err = decodeAuthority(job.rule.Authority); err != nil {
		return err
	}
	if started {
		err = s.holdUnwanted(ctx, *item, job.rule)
	} else if ended, startErr := s.start(ctx, &job, item); startErr != nil || ended {
		return startErr
	}
	if err != nil {
		return err
	}
	return s.deliver(ctx, item, job.authority)
}

// holdUnwanted leaves drafts to a person that the rule would not publish any
// more, because it or what the network tells changed while their files were checked.
func (s *Service) holdUnwanted(ctx context.Context, item models.CrosspostItem, rule models.CrosspostRule) error {
	itemID := item.ID
	if rule.AskFirst {
		return s.holdAll(ctx, itemID, "", "")
	}
	accounts, err := s.loadAccounts(ctx, s.db, []string{item.OriginAccountID})
	if err != nil {
		return err
	}
	if support := s.support(ctx, accounts[item.OriginAccountID]); support.NeedsReview {
		return s.holdAll(ctx, itemID, "", support.Note)
	}
	destinations, err := loadDestinations(ctx, s.db, []string{rule.ID})
	if err != nil {
		return err
	}
	var removed []string
	query := s.unsent(itemID).Column("destination_account_id").Where("automatic")
	if wanted := destinations[rule.ID]; len(wanted) > 0 {
		query = query.Where("destination_account_id NOT IN (?)", bun.List(wanted))
	}
	if err := query.Scan(ctx, &removed); err != nil {
		return fmt.Errorf("find copies the rule no longer makes: %w", err)
	}
	return s.holdCopies(ctx, s.db, itemID, "", removed, reasonTakenOut)
}

// stop leaves drafts that exist to a person. A post without any waits, because
// what stopped it can pass.
func (s *Service) stop(ctx context.Context, item *models.CrosspostItem, refusal string) error {
	if item.State != models.CrosspostItemCopying {
		return &postpone{until: s.now().Add(noAccessPoll)}
	}
	if err := s.holdAll(ctx, item.ID, "", refusal); err != nil {
		return err
	}
	return s.finish(ctx, item, workspaceaccess.StoredAuthority{})
}

// tooLateToStart says why a post that has no copies yet will not get any.
func (s *Service) tooLateToStart(item models.CrosspostItem, rule models.CrosspostRule) string {
	switch {
	case !rule.Enabled || madeBefore(item.PostedAt, rule.EnabledAt):
		return reasonRuleOff
	case s.now().Sub(item.PostedAt) <= tooLate || s.now().Sub(item.LastPartAt) <= tooLate:
		return ""
	case item.State == models.CrosspostItemChecking:
		return reasonUnsure
	}
	return reasonTooLate
}

func (s *Service) start(ctx context.Context, job *work, item *models.CrosspostItem) (bool, error) {
	accounts, err := s.loadAccounts(ctx, s.db, []string{item.OriginAccountID})
	if err != nil {
		return false, err
	}
	job.origin, job.item = accounts[item.OriginAccountID], *item
	ended, err := s.prepare(ctx, job)
	*item = job.item
	return ended, err
}

// prepare reads the finished post, decides and creates its copies as drafts.
// It reports true when the post ended without one.
func (s *Service) prepare(ctx context.Context, job *work) (bool, error) {
	thread, err := s.present(ctx, job.origin, job.item.OriginalID)
	if errors.Is(err, platform.ErrAuthoredPostGone) {
		return true, s.finishSkipped(ctx, &job.item, reasonDeleted)
	}
	if err != nil {
		return false, err
	}
	root := thread[0]
	if madeBefore(root.CreatedAt, job.rule.EnabledAt) || root.Kind == platform.AuthoredReply || root.Kind == platform.AuthoredRepost {
		return true, s.forget(ctx, job.item.ID)
	}
	thread, ended, err := s.withoutOwn(ctx, job, thread)
	if err != nil || ended {
		return ended, err
	}

	support := s.support(ctx, job.origin)
	quiet := threadQuiet(support)
	if err := s.refresh(ctx, job, thread, quiet); err != nil {
		return false, err
	}
	now, growing := s.now(), false
	if job.item.DueAt.After(now) {
		growing = job.item.LastPartAt.Add(quiet).After(now) && now.Sub(root.CreatedAt) > growthLimit
		if !growing {
			return false, &postpone{until: job.item.DueAt, state: models.CrosspostItemWaiting}
		}
	}
	if skip, untagged := skipReason(thread, job.rule, support.AudienceUnknown); untagged {
		return true, s.forget(ctx, job.item.ID)
	} else if skip != "" {
		return true, s.finishSkipped(ctx, &job.item, skip)
	}

	hold, err := s.holdForAll(ctx, job, thread, growing)
	if err != nil {
		return false, err
	}
	return s.decide(ctx, job, thread, hold)
}

// holdForAll says why no account gets this post before a person has seen it.
func (s *Service) holdForAll(ctx context.Context, job *work, thread []platform.AuthoredPost, growing bool) (string, error) {
	if growing {
		return reasonGrowing, nil
	}
	if reason := holdReason(thread, job.origin); reason != "" {
		return reason, nil
	}
	if support := s.support(ctx, job.origin); support.NeedsReview && !job.rule.AskFirst {
		return support.Note, nil
	}
	return s.overDailyLimit(ctx, job.item)
}

// withoutOwn leaves out what OpenPost published itself. It reports true when
// that ends the post, and waits while a publish on the account is unresolved.
func (s *Service) withoutOwn(ctx context.Context, job *work, thread []platform.AuthoredPost) ([]platform.AuthoredPost, bool, error) {
	own, err := s.loadOwnPosts(ctx, job.origin)
	if err != nil {
		return nil, false, err
	}
	root := thread[0]
	if own.published(job.origin.Platform, root.ID, root.Aliases) {
		return nil, true, s.forget(ctx, job.item.ID)
	}
	if slices.ContainsFunc(thread, func(post platform.AuthoredPost) bool { return own.unsettled(post.CreatedAt) }) {
		if s.now().Sub(root.CreatedAt) > tooLate {
			return nil, true, s.finishSkipped(ctx, &job.item, reasonUnsure)
		}
		return nil, false, &postpone{until: s.now().Add(time.Minute), state: models.CrosspostItemChecking}
	}
	return slices.DeleteFunc(thread, func(post platform.AuthoredPost) bool {
		return own.published(job.origin.Platform, post.ID, post.Aliases)
	}), false, nil
}

// present returns the post as it is now, with the author's own replies, or a
// postponement when the network cannot say.
func (s *Service) present(ctx context.Context, origin models.SocialAccount, postID string) ([]platform.AuthoredPost, error) {
	page, err := s.readThread(ctx, origin, postID)
	var known *platform.NativePostError
	switch {
	case err == nil && len(page.Posts) == 0:
		return nil, fmt.Errorf("%s returned no post", origin.Platform)
	case err == nil:
		thread := slices.Clone(page.Posts)
		if index := slices.IndexFunc(thread, func(post platform.AuthoredPost) bool { return post.ID == postID }); index > 0 {
			root := thread[index]
			thread = slices.Insert(slices.Delete(thread, index, index+1), 0, root)
		}
		return thread, nil
	case errors.Is(err, errBudgetUsed):
		return nil, &postpone{until: s.now().Add(budgetPoll)}
	case errors.As(err, &known) && known.Status == platform.NativePostRateLimited:
		return nil, &postpone{until: s.now().Add(max(known.RetryAfter, time.Minute))}
	case errors.As(err, &known) && known.Status != platform.NativePostFailed:
		// The watched account shows the same problem and what helps.
		return nil, &postpone{until: s.now().Add(quietPace)}
	}
	return nil, err
}

// refresh stores the present version, which is what people see from now on.
func (s *Service) refresh(ctx context.Context, job *work, thread []platform.AuthoredPost, quiet time.Duration) error {
	root := thread[0]
	job.item.Excerpt, job.item.SourceURL = textutil.TruncateRunes(root.Text, excerptLength), root.URL
	job.item.PostedAt, job.item.LastPartAt, job.item.Parts = root.CreatedAt, root.CreatedAt, len(thread)
	for _, part := range thread {
		if part.CreatedAt.After(job.item.LastPartAt) {
			job.item.LastPartAt = part.CreatedAt
		}
	}
	job.item.DueAt = dueAt(job.item, job.rule, quiet)
	_, err := s.db.NewUpdate().Model(&job.item).Column("excerpt", "source_url", "posted_at", "last_part_at", "parts").WherePK().Exec(ctx)
	return err
}

// skipReason is set when the author or the rule keeps the post from being
// copied. untagged means the rule never wanted it.
func skipReason(thread []platform.AuthoredPost, rule models.CrosspostRule, audienceUnknown bool) (reason string, untagged bool) {
	tagged := rule.OnlyTag == ""
	for i, part := range thread {
		switch {
		case hasTag(part.Text, noCopyTag):
			return reasonNoCopy, false
		case hasPhrase(part.Text, rule.SkipPhrase):
			return reasonPhrase, false
		case part.Audience == platform.AuthoredPublic,
			part.Audience == platform.AuthoredUnlisted && i > 0,
			part.Audience == platform.AuthoredAudienceUnknown && audienceUnknown:
		default:
			reason = reasonNotPublic
		}
		tagged = tagged || hasTag(part.Text, rule.OnlyTag)
	}
	if reason == "" && thread[0].Kind == platform.AuthoredQuote {
		reason = reasonQuote
	}
	return reason, !tagged
}

// holdReason names what any copy of the thread would lose.
func holdReason(thread []platform.AuthoredPost, origin models.SocialAccount) string {
	for i, part := range thread {
		switch {
		case part.HasPoll:
			return reasonPoll
		case len(part.OtherParts) > 0:
			return "Has " + part.OtherParts[0] + ", which would be missing in a copy."
		case i > 0 && part.Kind == platform.AuthoredQuote:
			return reasonPartQuote
		}
		for _, media := range part.Media {
			if media.URL == "" {
				return capabilities.ProviderDisplayName(origin.Platform) + " did not hand out " + mediaNoun(media.Kind) + ". Add it, then publish."
			}
		}
	}
	return ""
}

func mediaNoun(kind platform.AuthoredMediaKind) string {
	switch kind {
	case platform.AuthoredVideo:
		return "a video"
	case platform.AuthoredGIF:
		return "a GIF"
	}
	return "a picture"
}

func (s *Service) overDailyLimit(ctx context.Context, item models.CrosspostItem) (string, error) {
	var copied int
	err := s.db.NewSelect().TableExpr("crosspost_copies AS copy").
		ColumnExpr("COUNT(DISTINCT copy.item_id)").
		Join("JOIN crosspost_items AS item ON item.id = copy.item_id").
		Where("item.rule_id = ? AND item.id <> ? AND copy.automatic AND copy.created_at > ?", item.RuleID, item.ID, s.now().Add(-24*time.Hour)).
		Scan(ctx, &copied)
	if err != nil || copied < copiesPerDay {
		return "", err
	}
	return fmt.Sprintf("This rule already copied %d posts in the last 24 hours.", copiesPerDay), nil
}

// outcome is the decision for one account of the rule.
type outcome struct {
	account models.SocialAccount
	verdict
	// hasPost marks an account that misses nothing.
	hasPost bool
}

// decide settles each account and creates the drafts. Accounts that take the
// same number of posts share one. It reports true when the post ended without a draft.
func (s *Service) decide(ctx context.Context, job *work, thread []platform.AuthoredPost, hold string) (bool, error) {
	parts, err := s.draftParts(ctx, job, thread)
	if err != nil {
		return false, err
	}
	if len(parts) == 0 {
		return true, s.finishSkipped(ctx, &job.item, reasonEmpty)
	}
	warning, sensitive := "", false
	for _, post := range thread {
		warning = textutil.FirstNonEmpty(warning, post.ContentWarning)
		sensitive = sensitive || post.Sensitive
	}
	outcomes, err := s.judgeAll(ctx, job, parts, warning, sensitive, hold)
	if err != nil {
		return false, err
	}
	groups := map[int][]outcome{}
	for _, each := range outcomes {
		if each.skip == "" {
			size := max(each.posts, len(parts))
			groups[size] = append(groups[size], each)
		}
	}
	if len(groups) == 0 {
		return true, s.finishWith(ctx, &job.item, outcomes)
	}
	media, problem, err := s.importMedia(ctx, job, parts)
	if err != nil {
		return false, err
	}
	for i := range outcomes {
		if problem != "" && outcomes[i].skip == "" {
			outcomes[i].hold = textutil.FirstNonEmpty(outcomes[i].hold, problem)
		}
	}
	var posts []CopyPost
	for _, size := range slices.Sorted(maps.Keys(groups)) {
		post, err := copyPost(parts, groups[size], size, media)
		if err != nil {
			return false, err
		}
		posts = append(posts, post)
	}
	return s.createDrafts(ctx, job, posts, outcomes)
}

// draftParts prepares the text of every post of the thread. A post that held
// nothing but the rule's tag disappears with it.
func (s *Service) draftParts(ctx context.Context, job *work, thread []platform.AuthoredPost) ([]draftPart, error) {
	saved, err := s.savedMentions(ctx, job.origin)
	if err != nil {
		return nil, err
	}
	var parts []draftPart
	for _, post := range thread {
		part := draftPart{text: prepareText(post, job.rule.OnlyTag, saved), media: post.Media}
		if part.text.body != "" || len(part.media) > 0 {
			parts = append(parts, part)
		}
	}
	return parts, nil
}

func (s *Service) judgeAll(ctx context.Context, job *work, parts []draftPart, warning string, sensitive bool, hold string) ([]outcome, error) {
	destinations, err := loadDestinations(ctx, s.db, []string{job.rule.ID})
	if err != nil {
		return nil, err
	}
	ids := destinations[job.rule.ID]
	if len(ids) == 0 {
		return nil, nil
	}
	accounts, err := s.loadAccounts(ctx, s.db, ids)
	if err != nil {
		return nil, err
	}
	var copies []models.CrosspostCopy
	if err := s.db.NewSelect().Model(&copies).Where("origin_account_id = ? AND original_id = ?", job.item.OriginAccountID, job.item.OriginalID).Scan(ctx); err != nil {
		return nil, err
	}
	outcomes := make([]outcome, 0, len(ids))
	for _, id := range ids {
		each := outcome{account: accounts[id]}
		taken := slices.ContainsFunc(copies, func(copy models.CrosspostCopy) bool { return copy.DestinationAccountID == id })
		switch {
		case taken:
			each.skip, each.hasPost = reasonOtherRule, true
		case !each.account.IsActive:
			each.skip = reasonInactive
		default:
			each.verdict = judge(each.account, parts, warning, sensitive)
			if each.skip == "" {
				if each.skip, err = s.sameText(ctx, each.account, job.item, parts); err != nil {
					return nil, err
				}
				each.hasPost = each.skip != ""
			}
		}
		if each.skip == "" {
			each.hold = textutil.FirstNonEmpty(hold, each.hold)
		}
		outcomes = append(outcomes, each)
	}
	return outcomes, nil
}

// normalized compares texts by their words, whatever their spacing and case.
func normalized(text string) string {
	return strings.Join(strings.Fields(strings.ToLower(strings.ReplaceAll(text, "@", ""))), " ")
}

// sameText says that these words are on the account already, or on their way
// there: from OpenPost, or by hand on an account that is watched too.
func (s *Service) sameText(ctx context.Context, account models.SocialAccount, item models.CrosspostItem, parts []draftPart) (string, error) {
	bodies := make([]string, len(parts))
	for i, part := range parts {
		bodies[i] = part.text.body
	}
	text, beginning := normalized(strings.Join(bodies, " ")), normalized(item.Excerpt)
	if len([]rune(text)) < sameTextLength {
		return "", nil
	}
	since := s.now().Add(-sameTextWindow)
	var byHand []string
	if err := s.db.NewSelect().Model((*models.CrosspostItem)(nil)).Column("excerpt").
		Where("origin_account_id = ? AND posted_at > ?", account.ID, since).Scan(ctx, &byHand); err != nil {
		return "", fmt.Errorf("load noticed posts of an account: %w", err)
	}
	if beginning != "" && slices.ContainsFunc(byHand, func(excerpt string) bool { return normalized(excerpt) == beginning }) {
		return reasonSameText, nil
	}
	var recent []struct{ Body, Status string }
	// A post that was just handed over, or is planned for later, is scheduled.
	if err := s.db.NewRaw(`SELECT COALESCE(NULLIF(string_agg(segment.body, ' ' ORDER BY segment.position), ''), rendition.body) AS body, rendition.status
		FROM renditions AS rendition LEFT JOIN rendition_segments AS segment ON segment.rendition_id = rendition.id
		WHERE rendition.social_account_id = ? AND (rendition.status = 'scheduled'
			OR (rendition.updated_at > ? AND (rendition.status IN ('publishing', 'published') OR (rendition.status = 'failed' AND rendition.error_code = ?))))
		GROUP BY rendition.id`, account.ID, since, deliveryfailure.CodeUnconfirmed).Scan(ctx, &recent); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("load recent posts of an account: %w", err)
	}
	for _, post := range recent {
		if normalized(post.Body) != text {
			continue
		}
		if post.Status == models.RenditionStatusScheduled || post.Status == models.RenditionStatusPublishing {
			return reasonOnItsWay, nil
		}
		return reasonSameText, nil
	}
	return "", nil
}

// savedMentions finds people the workspace saved, by their profile on the
// origin's network.
func (s *Service) savedMentions(ctx context.Context, origin models.SocialAccount) (savedMention, error) {
	var rows []models.SavedMention
	if err := s.db.NewSelect().Model(&rows).Column("id", "profile_json").Where("workspace_id = ?", origin.WorkspaceID).Scan(ctx); err != nil {
		return nil, fmt.Errorf("load saved mentions: %w", err)
	}
	targets := make([]posttext.MentionTarget, 0, len(rows))
	for _, row := range rows {
		var profiles []posttext.MentionProfile
		if json.Unmarshal([]byte(row.ProfileJSON), &profiles) != nil {
			continue
		}
		target := posttext.MentionTarget{Provider: "workspace", Kind: "profile", ID: row.ID, Profiles: profiles}
		if posttext.ValidateProfiles(target) == nil {
			targets = append(targets, target)
		}
	}
	authority := posttext.Authority(origin.InstanceURL)
	return func(mention platform.AuthoredMention) (posttext.MentionTarget, bool) {
		for _, target := range targets {
			for _, profile := range target.Profiles {
				if profile.Provider != origin.Platform || (profile.Authority != "" && posttext.Authority(profile.Authority) != authority) {
					continue
				}
				written := strings.TrimPrefix(strings.TrimSpace(profile.Text), "@")
				sameID := profile.Target != nil && mention.ProviderID != "" && profile.Target.ID == mention.ProviderID
				if sameID || (mention.Handle != "" && strings.EqualFold(written, strings.TrimPrefix(mention.Handle, "@"))) {
					return target, true
				}
			}
		}
		return posttext.MentionTarget{}, false
	}, nil
}

// importMedia stores each file once. Without a file the copy waits for a
// person: problem says what is missing.
func (s *Service) importMedia(ctx context.Context, job *work, parts []draftPart) (map[string]string, string, error) {
	stored, problem := map[string]string{}, ""
	for _, part := range parts {
		for _, media := range part.media {
			if media.URL == "" || stored[media.URL] != "" {
				continue
			}
			key := job.item.OriginAccountID + " " + job.item.OriginalID + " " + textutil.FirstNonEmpty(media.ID, media.URL)
			id, err := s.posts.ImportMedia(ctx, job.authority, key, media)
			var refused *Refusal
			switch {
			case err == nil:
				stored[media.URL] = id
				continue
			case errors.As(err, &refused):
				problem = refused.Message
				continue
			case ctx.Err() != nil:
				return nil, "", ctx.Err()
			case errors.Is(err, ErrBusy):
				return nil, "", &postpone{until: s.now().Add(time.Minute)}
			}
			slog.WarnContext(ctx, "copied_file_failed", "network", job.origin.Platform, "kind", media.Kind, "attempt", job.item.Attempts+1, "error", err)
			if job.item.Attempts+1 < downloadTries {
				return nil, "", &postpone{until: s.now().Add(2 * time.Minute), tries: true}
			}
			problem = "OpenPost could not download " + mediaNoun(media.Kind) + " from " + capabilities.ProviderDisplayName(job.origin.Platform) + ". Add it, then publish."
		}
	}
	return stored, problem, nil
}

// copyPost is the content for accounts that take the same number of posts.
func copyPost(parts []draftPart, group []outcome, size int, media map[string]string) (CopyPost, error) {
	if size > len(parts) {
		accounts, settings := make([]models.SocialAccount, len(group)), map[string]map[string]any{}
		for i, each := range group {
			accounts[i], settings[each.account.ID] = each.account, each.settings
		}
		pieces, possible := splitFor(accounts, settings, parts)
		if !possible {
			return CopyPost{}, fmt.Errorf("split a post for %d accounts", len(group))
		}
		parts = pieces
	}
	post := CopyPost{}
	for _, part := range parts {
		next := CopyPart{Body: part.text.body, Mentions: part.text.mentions}
		for _, file := range part.media {
			if id := media[file.URL]; id != "" {
				next.Media = append(next.Media, CopyMedia{ID: id, AltText: file.AltText})
			}
		}
		post.Parts = append(post.Parts, next)
	}
	for _, each := range group {
		post.Destinations = append(post.Destinations, CopyDestination{AccountID: each.account.ID, Settings: each.settings})
	}
	return post, nil
}

// createDrafts writes the drafts and the one copy each account may ever get
// in one step. It reports true when the rule was turned off meanwhile.
func (s *Service) createDrafts(ctx context.Context, job *work, posts []CopyPost, outcomes []outcome) (bool, error) {
	_, err := s.posts.Create(ctx, job.authority, job.item.ID, posts, func(ctx context.Context, tx bun.Tx, publicationIDs []string) error {
		enabled, err := tx.NewSelect().Model((*models.CrosspostRule)(nil)).Where("id = ? AND enabled", job.rule.ID).For("SHARE").Exists(ctx)
		if err != nil {
			return err
		}
		started, err := s.end(ctx, tx, &job.item, models.CrosspostItemCopying, "")
		if err != nil {
			return err
		}
		if !enabled || !started {
			return errRuleOff
		}
		holds := map[string]bool{}
		for _, each := range outcomes {
			holds[each.account.ID] = each.hold != ""
		}
		var copies []models.CrosspostCopy
		for i, post := range posts {
			for _, destination := range post.Destinations {
				copies = append(copies, newCopy(job.item, destination.AccountID, publicationIDs[i], !job.rule.AskFirst && !holds[destination.AccountID], s.now()))
			}
		}
		if err := insertCopies(ctx, tx, copies); err != nil {
			return err
		}
		return s.saveReasons(ctx, tx, job.item.ID, outcomes)
	})
	if err != nil {
		job.item.State = models.CrosspostItemWaiting
	}
	var refused *Refusal
	switch {
	case errors.As(err, &refused):
		return true, s.finishSkipped(ctx, &job.item, refused.Message)
	case errors.Is(err, errRuleOff):
		return true, s.finishSkipped(ctx, &job.item, reasonRuleOff)
	case errors.Is(err, errClaimed):
		// Another rule was faster. The next look sees its copy.
		return false, &postpone{until: s.now()}
	}
	return false, err
}

// saveReasons keeps one row per account of the rule.
func (s *Service) saveReasons(ctx context.Context, db bun.IDB, itemID string, outcomes []outcome) error {
	if len(outcomes) == 0 {
		return nil
	}
	rows := make([]models.CrosspostItemDestination, len(outcomes))
	for i, each := range outcomes {
		rows[i] = models.CrosspostItemDestination{
			ItemID: itemID, SocialAccountID: each.account.ID, Position: i,
			Reason: textutil.FirstNonEmpty(each.skip, each.hold), HasPost: each.hasPost,
		}
	}
	if _, err := db.NewInsert().Model(&rows).On("CONFLICT (item_id, social_account_id) DO UPDATE").
		Set("reason = EXCLUDED.reason, has_post = EXCLUDED.has_post").Exec(ctx); err != nil {
		return fmt.Errorf("save outcomes: %w", err)
	}
	return nil
}

// deliver publishes what may go out by itself and separates what waits for a
// person. It works from stored rows only, so it can run again at any point.
func (s *Service) deliver(ctx context.Context, item *models.CrosspostItem, authority workspaceaccess.StoredAuthority) error {
	byPost, err := s.copiesByPost(ctx, item.ID)
	if err != nil {
		return err
	}
	for publicationID, copies := range byPost {
		if !slices.ContainsFunc(copies, func(copy models.CrosspostCopy) bool { return copy.Automatic }) {
			continue
		}
		if err := s.deliverPost(ctx, item, authority, publicationID, copies); err != nil {
			return err
		}
	}
	return s.finish(ctx, item, authority)
}

func (s *Service) deliverPost(ctx context.Context, item *models.CrosspostItem, authority workspaceaccess.StoredAuthority, publicationID string, copies []models.CrosspostCopy) error {
	check, err := s.posts.Check(ctx, authority, publicationID)
	if err != nil {
		return s.holdRefused(ctx, item.ID, publicationID, err)
	}
	if check.Wait {
		if item.Attempts+1 < checkTries {
			return &postpone{until: s.now().Add(time.Minute), tries: true}
		}
		return s.holdAll(ctx, item.ID, publicationID, reasonUnchecked)
	}
	var held []string
	for i, copy := range copies {
		if reason, refused := check.Refused[copy.DestinationAccountID]; refused && copy.Automatic {
			if err := s.holdCopies(ctx, s.db, item.ID, publicationID, []string{copy.DestinationAccountID}, reason); err != nil {
				return err
			}
			copies[i].Automatic = false
		}
		if !copies[i].Automatic {
			held = append(held, copy.DestinationAccountID)
		}
	}
	if len(held) == len(copies) {
		return nil
	}
	if len(held) > 0 {
		slices.Sort(held)
		err := s.posts.Move(ctx, authority, item.ID+":held:"+strings.Join(held, ","), publicationID, held, func(ctx context.Context, tx bun.Tx, moved []string) error {
			_, err := tx.NewUpdate().Model((*models.CrosspostCopy)(nil)).Set("publication_id = ?", moved[0]).
				Where("item_id = ? AND publication_id = ? AND destination_account_id IN (?)", item.ID, publicationID, bun.List(held)).Exec(ctx)
			return err
		})
		if err != nil {
			return s.holdRefused(ctx, item.ID, publicationID, err)
		}
	}
	return s.holdRefused(ctx, item.ID, publicationID, s.posts.Publish(ctx, authority, item.ID+":publish:"+publicationID, publicationID))
}

// holdRefused turns a final refusal of the whole post into a draft that waits
// for a person. Any other error is tried again.
func (s *Service) holdRefused(ctx context.Context, itemID, publicationID string, err error) error {
	var refused *Refusal
	if errors.As(err, &refused) {
		return s.holdAll(ctx, itemID, publicationID, refused.Message)
	}
	return err
}

// unsent finds the copies that are still drafts. What is on its way, or live,
// stays as it is.
func (s *Service) unsent(itemID string) *bun.SelectQuery {
	return s.db.NewSelect().Model((*models.CrosspostCopy)(nil)).Where("item_id = ?", itemID).
		Where("EXISTS (SELECT 1 FROM publications AS post WHERE post.id = crosspost_copy.publication_id AND post.status IN (?, ?))",
			models.PublicationStatusDraft, models.PublicationStatusReady)
}

func (s *Service) copiesByPost(ctx context.Context, itemID string) (map[string][]models.CrosspostCopy, error) {
	var copies []models.CrosspostCopy
	if err := s.unsent(itemID).Order("destination_account_id").Scan(ctx, &copies); err != nil {
		return nil, fmt.Errorf("load copies: %w", err)
	}
	byPost := map[string][]models.CrosspostCopy{}
	for _, copy := range copies {
		byPost[copy.PublicationID] = append(byPost[copy.PublicationID], copy)
	}
	return byPost, nil
}

// holdAll leaves the copies of a post, or of all posts, to a person.
func (s *Service) holdAll(ctx context.Context, itemID, publicationID, reason string) error {
	var ids []string
	query := s.unsent(itemID).Column("destination_account_id").Where("automatic")
	if publicationID != "" {
		query = query.Where("publication_id = ?", publicationID)
	}
	if err := query.Scan(ctx, &ids); err != nil {
		return fmt.Errorf("load copies to hold: %w", err)
	}
	return s.holdCopies(ctx, s.db, itemID, publicationID, ids, reason)
}

func (s *Service) holdCopies(ctx context.Context, db bun.IDB, itemID, publicationID string, accountIDs []string, reason string) error {
	if len(accountIDs) == 0 {
		return nil
	}
	return db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		query := tx.NewUpdate().Model((*models.CrosspostCopy)(nil)).Set("automatic = FALSE").
			Where("item_id = ? AND destination_account_id IN (?)", itemID, bun.List(accountIDs))
		if publicationID != "" {
			query = query.Where("publication_id = ?", publicationID)
		}
		if _, err := query.Exec(ctx); err != nil {
			return fmt.Errorf("hold copies: %w", err)
		}
		_, err := tx.NewUpdate().Model((*models.CrosspostItemDestination)(nil)).Set("reason = ?", reason).
			Where("item_id = ? AND social_account_id IN (?)", itemID, bun.List(accountIDs)).Exec(ctx)
		return err
	})
}

// finish ends the work on a post. When a draft waits for a decision, its
// person hears about it once.
func (s *Service) finish(ctx context.Context, item *models.CrosspostItem, authority workspaceaccess.StoredAuthority) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		ended, err := s.end(ctx, tx, item, models.CrosspostItemDone, "")
		if err != nil || !ended || s.notifications == nil || authority.UserID == "" {
			return err
		}
		var held struct {
			PublicationID string
			Reason        string
		}
		err = tx.NewSelect().TableExpr("crosspost_copies AS copy").ColumnExpr("copy.publication_id, COALESCE(destination.reason, '') AS reason").
			Join("LEFT JOIN crosspost_item_destinations AS destination ON destination.item_id = copy.item_id AND destination.social_account_id = copy.destination_account_id").
			Where("copy.item_id = ? AND NOT copy.automatic AND copy.publication_id IS NOT NULL", item.ID).
			OrderExpr("destination.position, copy.destination_account_id").Limit(1).Scan(ctx, &held)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("find held copy: %w", err)
		}
		notice, err := notifications.NewHeldCopyOutcome(notifications.HeldCopyFacts{
			RecipientUserID: authority.UserID, WorkspaceID: item.WorkspaceID, ItemID: item.ID,
			PublicationID: held.PublicationID, Reason: held.Reason,
		})
		if err != nil {
			return err
		}
		return s.notifications.RecordWithDB(ctx, tx, notice)
	})
}

// finishWith ends a post that no account gets, with the reason of each.
func (s *Service) finishWith(ctx context.Context, item *models.CrosspostItem, outcomes []outcome) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if err := s.saveReasons(ctx, tx, item.ID, outcomes); err != nil {
			return err
		}
		_, err := s.end(ctx, tx, item, models.CrosspostItemDone, "")
		return err
	})
}

func (s *Service) finishSkipped(ctx context.Context, item *models.CrosspostItem, reason string) error {
	_, err := s.end(ctx, s.db, item, models.CrosspostItemSkipped, reason)
	return err
}

// end moves a post on and reports whether this call did it.
func (s *Service) end(ctx context.Context, db bun.IDB, item *models.CrosspostItem, state, reason string) (bool, error) {
	result, err := db.NewUpdate().Model((*models.CrosspostItem)(nil)).Set("state = ?, reason = ?, leased_until = NULL", state, reason).
		Where("id = ? AND state IN ('checking', 'waiting', 'copying')", item.ID).Exec(ctx)
	if err != nil {
		return false, fmt.Errorf("move noticed post on: %w", err)
	}
	changed, err := result.RowsAffected()
	item.State, item.Reason = state, reason
	return changed == 1, err
}

// forget removes a post that turned out to be none of the rule's business.
func (s *Service) forget(ctx context.Context, itemID string) error {
	slog.DebugContext(ctx, "Noticed post is not copied", "item_id", itemID)
	_, err := s.db.NewDelete().Model((*models.CrosspostItem)(nil)).Where("id = ?", itemID).Exec(ctx)
	return err
}
