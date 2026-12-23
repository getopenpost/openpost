package reviewlinks

import (
	"cmp"
	"context"
	"strings"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

const listLimit = 50

// ReviewLinkInfo is what the team sees about a link. It never carries the secret.
type ReviewLinkInfo struct {
	ID            string              `json:"id"`
	Status        string              `json:"status" enum:"open,finished,stopped,expired,unavailable" doc:"unavailable: its maker can no longer send posts for review, or the workspace stopped accepting links"`
	CreatedByName string              `json:"created_by_name" doc:"Display name of the team member who made it, or their username. Empty when they have set neither."`
	CreatedAt     time.Time           `json:"created_at"`
	ExpiresAt     time.Time           `json:"expires_at"`
	OpenedAt      time.Time           `json:"opened_at,omitzero" doc:"When someone last opened it"`
	Posts         []ReviewLinkPost    `json:"posts" nullable:"false"`
	LastDecision  *ReviewLinkDecision `json:"last_decision,omitempty"`
}

type ReviewLinkPost struct {
	ID    string `json:"id"`
	Label string `json:"label" doc:"The post's title, or the start of its text"`
	State string `json:"state" enum:"pending,approved,changes_requested,updating"`
}

type ReviewLinkDecision struct {
	Name     string    `json:"name" doc:"Name typed by the person who decided. Not verified."`
	Decision string    `json:"decision" enum:"approved,changes_requested"`
	At       time.Time `json:"at"`
}

// List returns the workspace's recent links, newest first. A publicationID
// narrows it to links that post was sent through and still belongs to.
func List(ctx context.Context, db bun.IDB, workspaceID, publicationID string) ([]ReviewLinkInfo, error) {
	var links []Link
	query := db.NewSelect().Model(&links).Where("link.workspace_id = ?", workspaceID).Order("link.created_at DESC").Limit(listLimit)
	if publicationID != "" {
		query = query.Where("EXISTS (SELECT 1 FROM publication_reviews AS review JOIN publications AS post ON post.review_id = review.id WHERE review.link_id = link.id AND post.id = ?)", publicationID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	infos := make([]ReviewLinkInfo, 0, len(links))
	for _, link := range links {
		info, err := link.info(ctx, db)
		if err != nil {
			return nil, err
		}
		infos = append(infos, info)
	}
	return infos, nil
}

func (l Link) info(ctx context.Context, db bun.IDB) (ReviewLinkInfo, error) {
	status, err := l.Status(ctx, db)
	if err != nil {
		return ReviewLinkInfo{}, err
	}
	info := ReviewLinkInfo{ID: l.ID, Status: status, CreatedAt: l.CreatedAt, ExpiresAt: l.ExpiresAt, OpenedAt: l.OpenedAt, Posts: []ReviewLinkPost{}}
	if l.IssuerID != "" {
		var user models.User
		if err := db.NewSelect().Model(&user).Column("display_name", "username").Where("id = ?", l.IssuerID).Scan(ctx); err != nil {
			return ReviewLinkInfo{}, err
		}
		info.CreatedByName = cmp.Or(strings.TrimSpace(user.DisplayName), strings.TrimSpace(user.Username))
	}
	reviews, err := l.Reviews(ctx, db)
	if err != nil {
		return ReviewLinkInfo{}, err
	}
	labels := map[string]string{}
	if len(reviews) > 0 {
		ids := make([]string, 0, len(reviews))
		for _, review := range reviews {
			ids = append(ids, review.PublicationID)
		}
		var posts []models.Publication
		if err := db.NewSelect().Model(&posts).Column("id", "title", "source_text").Where("id IN (?)", bun.List(ids)).Scan(ctx); err != nil {
			return ReviewLinkInfo{}, err
		}
		for _, post := range posts {
			labels[post.ID] = label(post)
		}
	}
	for _, review := range reviews {
		info.Posts = append(info.Posts, ReviewLinkPost{ID: review.PublicationID, Label: labels[review.PublicationID], State: review.State()})
	}
	var decisions []Event
	if err := db.NewSelect().Model(&decisions).Where("link_id = ? AND action IN (?, ?)", l.ID, ActionApproved, ActionChangesRequested).Order("created_at DESC").Limit(1).Scan(ctx); err != nil {
		return ReviewLinkInfo{}, err
	}
	for _, event := range decisions {
		info.LastDecision = &ReviewLinkDecision{Name: event.TypedName, Decision: event.Action, At: event.CreatedAt}
	}
	return info, nil
}

func label(post models.Publication) string {
	text := cmp.Or(strings.TrimSpace(post.Title), strings.TrimSpace(post.SourceText))
	line, _, _ := strings.Cut(text, "\n")
	runes := []rune(strings.TrimSpace(line))
	if len(runes) > 120 {
		return strings.TrimSpace(string(runes[:119])) + "…"
	}
	return string(runes)
}
