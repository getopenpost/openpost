package engagement

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/uptrace/bun"
)

const (
	// xSearchWindow is how far back X searches, less an hour of margin.
	xSearchWindow = 7*24*time.Hour - time.Hour
	// xOlderPostsTurn gives every fourth read to the posts after the newest.
	xOlderPostsTurn = 4
)

// xPost is one post of an X account and how far its replies were read.
type xPost struct {
	RenditionID string    `bun:"rendition_id" json:"id"`
	ExternalID  string    `bun:"external_id" json:"post"`
	Cursor      string    `bun:"cursor" json:"-"`
	PublishedAt time.Time `bun:"published_at" json:"-"`
}

// xContinuation is a read with more pages than one request returned.
type xContinuation struct {
	Posts     []xPost `json:"posts"`
	SinceID   string  `json:"since_id,omitempty"`
	NextToken string  `json:"next_token"`
	HighID    string  `json:"high_id,omitempty"`
}

// queueXReplies queues the account's next read when its turn has come. A
// manual refresh does not wait for the turn, only for the daily allowance.
func (s *Service) queueXReplies(ctx context.Context, account models.SocialAccount, manual bool) (bool, error) {
	now := s.now()
	available, _, err := s.xReadAvailable(ctx, account, now)
	if err != nil || !available {
		return false, err
	}
	if !manual {
		budget, err := s.loadXBudget(ctx, account.ID)
		if err != nil || budget.NextReadAt.After(now) {
			return false, err
		}
	}
	payload, _ := json.Marshal(subjectJob{AccountID: account.ID, Manual: manual})
	return s.enqueue(ctx, account.WorkspaceID, jobregistry.TypeEngagementSync, string(payload), now)
}

func (s *Service) loadXBudget(ctx context.Context, accountID string) (models.XEngagementReadBudget, error) {
	var budget models.XEngagementReadBudget
	err := s.db.NewSelect().Model(&budget).Where("social_account_id = ?", accountID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return budget, err
}

// syncXReplies spends one of the account's daily reads on many posts at once.
func (s *Service) syncXReplies(ctx context.Context, accountID string, manual bool) error {
	account, reader, err := s.xReader(ctx, accountID)
	if err != nil || reader == nil {
		return err
	}
	now := s.now()
	budget, err := s.loadXBudget(ctx, account.ID)
	if err != nil || (!manual && budget.NextReadAt.After(now)) {
		return err
	}
	read, err := s.nextXRead(ctx, account, budget, now)
	if err != nil || len(read.Posts) == 0 {
		return err
	}
	renditions, externalIDs := make([]string, len(read.Posts)), make([]string, len(read.Posts))
	for index, post := range read.Posts {
		renditions[index], externalIDs[index] = post.RenditionID, post.ExternalID
	}
	token, err := s.engagementToken(ctx, account)
	if err != nil {
		return s.recordStates(ctx, renditions, account, "permission_required", "authentication", "Reconnect this account to resume engagement collection.", true, 24*time.Hour, 0)
	}
	allowed, _, err := s.reserveXReadAttempt(ctx, account, now)
	if err != nil || !allowed {
		return err
	}
	page, err := reader.ListCommentPage(ctx, token, account.AccountID, externalIDs, platform.IncrementalCommentRequest{
		SinceID: read.SinceID, NextToken: read.NextToken, Limit: xCommentPageSize,
	})
	if err != nil {
		// A page token does not outlive a failure: the posts start again from
		// what was stored for them.
		_, clearErr := s.db.NewUpdate().Model((*models.XEngagementReadBudget)(nil)).Set("continuation = ''").Where("social_account_id = ?", account.ID).Exec(ctx)
		return errors.Join(clearErr, s.recordReadFailure(ctx, renditions, account, err, readFailureOptions{backfillComplete: true}))
	}
	read.HighID, read.NextToken = maxProviderID(read.HighID, page.HighestID), strings.TrimSpace(page.NextToken)
	return s.storeXReplies(ctx, account, read, page.Comments, now)
}

// xReader is nil when the replies to this account are not to be read.
func (s *Service) xReader(ctx context.Context, accountID string) (models.SocialAccount, platform.IncrementalCommentAdapter, error) {
	var account models.SocialAccount
	err := s.db.NewSelect().Model(&account).
		Where("id = ? AND platform = 'x' AND is_active AND publishing_connection_id IS NULL", accountID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return account, nil, nil
	}
	if err != nil {
		return account, nil, err
	}
	commenter := s.adapter(ctx, account)
	reader, ok := commenter.(platform.IncrementalCommentAdapter)
	if !ok || !s.isEngagementEnabled(ctx, account.ID) || len(platform.MissingAnalyticsScopes(account.GrantedScopes, commenter.EngagementSupport().RequiredScopes)) > 0 {
		return account, nil, nil
	}
	return account, reader, nil
}

// nextXRead finishes a longer read first. Otherwise it takes the newest posts,
// where replies are likely, and in every fourth turn the older ones that waited
// longest.
func (s *Service) nextXRead(ctx context.Context, account models.SocialAccount, budget models.XEngagementReadBudget, now time.Time) (xContinuation, error) {
	var read xContinuation
	if json.Unmarshal([]byte(budget.Continuation), &read) == nil && read.NextToken != "" && len(read.Posts) > 0 {
		return read, nil
	}
	newest, err := s.xPosts(ctx, account, now, func(query *bun.SelectQuery) *bun.SelectQuery {
		return query.Where("COALESCE(publication.actual_run_at, publication.updated_at) >= ?", now.Add(-xSearchWindow)).
			OrderExpr("published_at DESC, rendition.id DESC")
	})
	if err != nil {
		return read, err
	}
	used := 0
	day, _ := xBudgetWindow(now)
	if budget.WindowStart.Equal(day) {
		used = budget.AttemptsUsed
	}
	turn := int(day.Unix()/86400)*s.xDailyReadBudget + used
	posts := newest
	if len(newest) == 0 || turn%xOlderPostsTurn == xOlderPostsTurn-1 {
		skip := []string{""}
		for _, post := range newest {
			skip = append(skip, post.RenditionID)
		}
		older, err := s.xPosts(ctx, account, now, func(query *bun.SelectQuery) *bun.SelectQuery {
			return query.Where("rendition.id NOT IN (?)", bun.List(skip)).
				OrderExpr("state.last_attempted_at ASC NULLS FIRST, published_at DESC, rendition.id DESC")
		})
		if err != nil {
			return read, err
		}
		if len(older) > 0 {
			posts = older
		}
	}
	return xContinuation{Posts: posts, SinceID: xSinceID(posts, now)}, nil
}

func (s *Service) xPosts(ctx context.Context, account models.SocialAccount, now time.Time, order func(*bun.SelectQuery) *bun.SelectQuery) ([]xPost, error) {
	var posts []xPost
	// An older database can hold the same X account twice, from before a
	// reconnect. Its posts are read through the connected one.
	err := s.db.NewSelect().TableExpr("renditions AS rendition").
		ColumnExpr("rendition.id AS rendition_id, rendition.external_id, COALESCE(state.cursor, '') AS cursor").
		ColumnExpr("COALESCE(publication.actual_run_at, publication.updated_at) AS published_at").
		Join("JOIN publications AS publication ON publication.id = rendition.publication_id").
		Join("JOIN social_accounts AS account ON account.id = rendition.social_account_id").
		Join("LEFT JOIN engagement_sync_states AS state ON state.rendition_id = rendition.id").
		Where("publication.workspace_id = ? AND account.platform = 'x' AND account.publishing_connection_id IS NULL", account.WorkspaceID).
		Where("account.id = ? OR (account.account_id = ? AND NOT account.is_active)", account.ID, account.AccountID).
		Where("rendition.status = ? AND rendition.external_id <> ''", models.RenditionStatusPublished).
		Apply(collectedPosts(now)).Apply(order).Limit(platform.CommentPagePosts).Scan(ctx, &posts)
	return posts, err
}

// xSinceID is the point up to which every post of a read was read already. A
// post is older than its replies, so a new post starts at its own ID. X refuses
// an ID from before the time it searches, and needs none then.
func xSinceID(posts []xPost, now time.Time) string {
	since := ""
	for index, post := range posts {
		own := maxProviderID(decodeXCommentCursor(post.Cursor).SinceID, post.ExternalID)
		if index == 0 || maxProviderID(since, own) == since {
			since = own
		}
	}
	id, err := strconv.ParseInt(since, 10, 64)
	if err != nil || time.UnixMilli(id>>22+1288834974657).Before(now.Add(-xSearchWindow)) {
		return ""
	}
	return since
}

func (s *Service) storeXReplies(ctx context.Context, account models.SocialAccount, read xContinuation, comments []platform.Comment, now time.Time) error {
	byPost := make(map[string][]platform.Comment, len(read.Posts))
	for _, comment := range comments {
		byPost[comment.ConversationID] = append(byPost[comment.ConversationID], comment)
	}
	continuation := ""
	if read.NextToken != "" {
		encoded, err := json.Marshal(read)
		if err != nil {
			return err
		}
		continuation = string(encoded)
	}
	return s.db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		if err := organizationguard.LockWorkspace(ctx, tx, account.WorkspaceID); err != nil {
			return err
		}
		for _, post := range read.Posts {
			if err := s.storeXPost(ctx, tx, account, post, byPost[post.ExternalID], read, now); err != nil {
				return err
			}
		}
		_, err := tx.NewUpdate().Model((*models.XEngagementReadBudget)(nil)).
			Set("last_read_at = ?, continuation = ?", now, continuation).Where("social_account_id = ?", account.ID).Exec(ctx)
		return err
	})
}

func (s *Service) storeXPost(ctx context.Context, tx bun.Tx, account models.SocialAccount, post xPost, comments []platform.Comment, read xContinuation, now time.Time) error {
	var rendition models.Rendition
	err := tx.NewSelect().Model(&rendition).Where("id = ?", post.RenditionID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if len(comments) > 0 {
		var publication models.Publication
		if err := tx.NewSelect().Model(&publication).Where("id = ?", rendition.PublicationID).Scan(ctx); err != nil {
			return err
		}
		if err := s.storeComments(ctx, tx, rendition, account, publication, comments, now); err != nil {
			return err
		}
	}
	var old models.EngagementSyncState
	if err := tx.NewSelect().Model(&old).Where("id = ?", syncStateID(rendition.ID)).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	cursor := decodeXCommentCursor(old.Cursor)
	complete := read.NextToken == ""
	if complete {
		cursor.SinceID = maxProviderID(cursor.SinceID, read.HighID)
	}
	encoded, err := json.Marshal(cursor)
	if err != nil {
		return err
	}
	_, err = tx.NewInsert().Model(&models.EngagementSyncState{
		ID: syncStateID(rendition.ID), WorkspaceID: account.WorkspaceID, RenditionID: rendition.ID,
		SocialAccountID: account.ID, Platform: account.Platform, Status: "ok", Cursor: string(encoded), BackfillComplete: complete,
		LastAttemptedAt: now, LastSuccessAt: now, CreatedAt: now, UpdatedAt: now,
	}).On("CONFLICT (id) DO UPDATE").
		Set("status = EXCLUDED.status, error_code = '', error_message = ''").
		Set("cursor = EXCLUDED.cursor, backfill_complete = EXCLUDED.backfill_complete").
		Set("last_attempted_at = EXCLUDED.last_attempted_at, last_success_at = EXCLUDED.last_success_at").
		Set("next_sync_at = NULL, empty_streak = 0, updated_at = EXCLUDED.updated_at").Exec(ctx)
	return err
}

// nextXReadAt spreads what is left of today's reads over the rest of the day.
func (s *Service) nextXReadAt(used int, now time.Time) time.Time {
	_, tomorrow := xBudgetWindow(now)
	left := max(s.xDailyReadBudget-used, 0)
	if left == 0 {
		return tomorrow
	}
	return now.Add(tomorrow.Sub(now) / time.Duration(left+1))
}

type xCommentCursor struct {
	SinceID string `json:"since_id,omitempty"`
}

func decodeXCommentCursor(stored string) xCommentCursor {
	var cursor xCommentCursor
	if stored = strings.TrimSpace(stored); stored != "" && json.Unmarshal([]byte(stored), &cursor) != nil {
		cursor.SinceID = stored
	}
	cursor.SinceID = boundedText(cursor.SinceID, 512)
	return cursor
}

// maxProviderID compares numeric IDs of any length.
func maxProviderID(left, right string) string {
	left, right = strings.TrimSpace(left), strings.TrimSpace(right)
	if cmp.Or(cmp.Compare(len(left), len(right)), strings.Compare(left, right)) < 0 {
		return right
	}
	return left
}
