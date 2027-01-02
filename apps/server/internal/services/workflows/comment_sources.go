package workflows

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

// Read canonical Inbox inventory. Provider discovery and retries stay in the
// engagement collector; opening or polling a workflow never fetches comments.
func (s *Service) commentItems(ctx context.Context, workspaceID string, source Source, since time.Time, record *workflowRecord) ([]SourceItem, error) {
	var rows []models.EngagementItem
	query := s.db.NewSelect().Model(&rows).Where("workspace_id = ? AND kind = ? AND is_ours = ? AND deleted_at IS NULL AND hidden = ?", workspaceID, "comment", false, false).
		Where("social_account_id IN (?)", bun.List(source.AccountIDs)).
		Where("remote_created_at IS NOT NULL").
		Where("remote_created_at >= ?", since).
		Where("created_at >= ?", since).
		Where("NOT EXISTS (SELECT 1 FROM engagement_automation_optouts o WHERE o.social_account_id = engagement_item.social_account_id AND o.author_remote_id = engagement_item.author_remote_id)").
		Where("NOT EXISTS (SELECT 1 FROM engagement_item_backfills b WHERE b.engagement_item_id = engagement_item.id)").
		Limit(maxSourceItems)
	if record == nil {
		query = query.Order("created_at DESC", "id DESC")
	} else {
		query = query.Order("created_at ASC", "id ASC")
	}
	if len(source.RenditionIDs) > 0 || len(source.PostIDs) > 0 {
		query = query.WhereGroup(" AND ", func(q *bun.SelectQuery) *bun.SelectQuery {
			if len(source.RenditionIDs) > 0 {
				q = q.WhereOr("rendition_id IN (?)", bun.List(source.RenditionIDs))
			}
			if len(source.PostIDs) > 0 {
				q = q.WhereOr("conversation_remote_id IN (?) OR rendition_id IN (SELECT id FROM renditions WHERE external_id IN (?))", bun.List(source.PostIDs), bun.List(source.PostIDs))
			}
			return q
		})
	}
	if source.TopLevelOnly {
		query = query.Where("parent_remote_id = ''")
	}
	if record != nil {
		query = query.Where("NOT EXISTS (SELECT 1 FROM workflow_events e WHERE e.workflow_id = ? AND e.source_fingerprint = ? AND e.event_key = engagement_item.id)", record.ID, record.SourceFingerprint)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	items := make([]SourceItem, 0, len(rows))
	for _, row := range rows {
		if row.RemoteCreatedAt.IsZero() {
			continue
		}
		excluded := !commentTextMatches(row.Body, source)
		if excluded && record == nil {
			continue
		}
		author := textutil.FirstNonEmpty(row.AuthorName, row.AuthorHandle)
		if dataretention.ExpiringNames(row.Platform) {
			author = "" // a run keeps what it read for longer than the name may stay
		}
		items = append(items, SourceItem{Excluded: excluded, ID: row.ID, EngagementID: row.ID, AccountID: row.SocialAccountID, RenditionID: row.RenditionID, Body: row.Body, Title: author, AuthorName: author, Platform: row.Platform, CreatedAt: row.RemoteCreatedAt.UTC().Format(time.RFC3339)})
	}
	if record != nil {
		slices.Reverse(items)
	}
	return items, nil
}

func commentTextMatches(body string, source Source) bool {
	return commentKeywordMatches(body, source.Keywords, source.MatchMode) &&
		(len(source.ExcludedKeywords) == 0 || !commentKeywordMatches(body, source.ExcludedKeywords, source.MatchMode))
}

func commentKeywordMatches(body string, keywords []string, mode string) bool {
	if len(keywords) == 0 {
		return true
	}
	lowerBody, err := bytebudget.ToLower(bytebudget.New(maxStepOutputBytes), strings.TrimSpace(body))
	if err != nil {
		return false
	}
	for _, keyword := range keywords {
		lowerKeyword, err := bytebudget.ToLower(bytebudget.New(maxStepOutputBytes), strings.TrimSpace(keyword))
		if err != nil || lowerKeyword == "" {
			continue
		}
		switch mode {
		case "exact":
			if lowerBody == lowerKeyword {
				return true
			}
		case "contains":
			if strings.Contains(lowerBody, lowerKeyword) {
				return true
			}
		default:
			if commentPhraseMatches(lowerBody, lowerKeyword) {
				return true
			}
		}
	}
	return false
}

// Resolve overlap before admitting work, so queue timing never decides which
// campaign answers. Explicit priority wins; equal priority uses older rules.
func commentWorkflowWins(ctx context.Context, db bun.IDB, current workflowRecord, steps []Step, itemID string) (bool, error) {
	var item models.EngagementItem
	if err := db.NewSelect().Model(&item).Where("id = ? AND workspace_id = ?", itemID, current.WorkspaceID).Scan(ctx); err != nil {
		return false, err
	}
	if !commentItemEligible(item) {
		return false, nil
	}
	backfilled, err := commentItemBackfilled(ctx, db, item.ID)
	if err != nil || backfilled {
		return false, err
	}
	if !commentResponseSteps(steps) {
		return true, nil
	}
	var candidates []workflowRecord
	if err := db.NewSelect().Model(&candidates).Column("id", "published_json", "source_started_at").Where("workspace_id = ? AND enabled = ?", current.WorkspaceID, true).Order("created_at ASC", "id ASC").Limit(maxWorkflows).Scan(ctx); err != nil {
		return false, err
	}
	winner := ""
	priority := 101
	for _, candidate := range candidates {
		var def Definition
		if err := json.Unmarshal([]byte(candidate.PublishedJSON), &def); err != nil {
			return false, err
		}
		source := def.Source
		if !commentResponseSteps(def.Steps) {
			continue
		}
		matches, err := commentCandidateMatchesEligible(ctx, db, candidate, source, item)
		if err != nil {
			return false, err
		}
		if !matches {
			continue
		}

		p := source.Priority
		if p == 0 {
			p = 50
		}
		if p < priority {
			winner = candidate.ID
			priority = p
		}
	}
	return winner == current.ID, nil
}

func commentItemEligible(item models.EngagementItem) bool {
	return item.Kind == "comment" && !item.IsOurs && !item.Hidden && item.DeletedAt.IsZero() && !item.RemoteCreatedAt.IsZero()
}

func commentItemBackfilled(ctx context.Context, db bun.IDB, itemID string) (bool, error) {
	return db.NewSelect().
		TableExpr("engagement_item_backfills").
		Where("engagement_item_id = ?", itemID).
		Exists(ctx)
}

func commentResponseSteps(steps []Step) bool {
	return findStep(steps, func(step Step) bool { return isCommentAction(step.Kind) || step.Fallback == "review" }) != nil
}

func commentPhraseMatches(body, keyword string) bool {
	split := func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '_' }
	words := strings.FieldsFunc(body, split)
	phrase := strings.FieldsFunc(keyword, split)
	if len(phrase) == 0 {
		return strings.Contains(body, keyword)
	}
	if len(phrase) > len(words) {
		return false
	}
	for i := 0; i <= len(words)-len(phrase); i++ {
		if slices.Equal(words[i:i+len(phrase)], phrase) {
			return true
		}
	}
	return false
}

func commentCandidateMatchesEligible(ctx context.Context, db bun.IDB, candidate workflowRecord, source Source, item models.EngagementItem) (bool, error) {
	if source.Kind != "comment_received" || !slices.Contains(source.AccountIDs, item.SocialAccountID) || candidate.SourceStartedAt == nil || item.RemoteCreatedAt.IsZero() || item.RemoteCreatedAt.Before(*candidate.SourceStartedAt) || item.CreatedAt.Before(*candidate.SourceStartedAt) {
		return false, nil
	}
	if source.TopLevelOnly && item.ParentRemoteID != "" {
		return false, nil
	}
	if matches, err := commentPostMatches(ctx, db, source, item); err != nil || !matches {
		return false, err
	}

	return commentTextMatches(item.Body, source), nil
}

func commentPostMatches(ctx context.Context, db bun.IDB, source Source, item models.EngagementItem) (bool, error) {
	if len(source.RenditionIDs) == 0 && len(source.PostIDs) == 0 {
		return true, nil
	}

	match := slices.Contains(source.RenditionIDs, item.RenditionID) || slices.Contains(source.PostIDs, item.ConversationRemoteID)
	if !match && item.RenditionID != "" {
		var rendition models.Rendition
		if err := db.NewSelect().Model(&rendition).Where("id = ?", item.RenditionID).Scan(ctx); err != nil {
			return false, err
		}
		match = slices.Contains(source.PostIDs, rendition.ExternalID)
	}

	return match, nil
}
