// Package reviewlinks owns the links that let a client approve posts without an
// account. A link is a delegation from the editor who made it: it opens only
// the versions sent through it, records one decision for each, and stops when
// it expires, is stopped, has nothing left to answer, or its maker can no
// longer send posts for review.
package reviewlinks

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	MaxDays = 30
	MaxName = 80
	MaxNote = 4000
)

// Link states. Unavailable covers an unknown token and a link whose maker lost
// the right to send posts for review, which its holder cannot tell apart.
const (
	StatusOpen        = "open"
	StatusFinished    = "finished"
	StatusStopped     = "stopped"
	StatusExpired     = "expired"
	StatusUnavailable = "unavailable"
)

// What an audit event records.
const (
	ActionSent             = "sent"
	ActionApproved         = "approved"
	ActionChangesRequested = "changes_requested"
	ActionStopped          = "stopped"
)

// ErrUnavailable means the link cannot be used. Its holder learns why from Status.
var ErrUnavailable = errors.New("this review link is no longer available")

// ErrBrowserRequired keeps API credentials, and the automations that hold them,
// from minting a link and approving their own posts through it.
var ErrBrowserRequired = errors.New("sign in with a browser and edit access to send posts through a link")

// ErrNotAllowed reports a workspace that accepts only named approvers.
var ErrNotAllowed = errors.New("this workspace needs a named approver; an admin can allow review links in settings")

type Link struct {
	bun.BaseModel `bun:"table:review_links,alias:link"`
	ID            string `bun:",pk"`
	WorkspaceID   string
	IssuerID      string `bun:",nullzero"`
	MembershipAt  time.Time
	TokenHash     string
	CreatedAt     time.Time
	ExpiresAt     time.Time
	OpenedAt      time.Time `bun:",nullzero"`
	CompletedAt   time.Time `bun:",nullzero"`
	RevokedAt     time.Time `bun:",nullzero"`
}

type Event struct {
	bun.BaseModel `bun:"table:review_link_events,alias:event"`
	ID            string `bun:",pk"`
	LinkID        string
	WorkspaceID   string
	Action        string
	PublicationID string
	ReviewID      string
	Epoch         int
	ActorID       string
	TypedName     string
	CreatedAt     time.Time
}

func digest(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// AuthorizeSender checks that this person may send posts of the workspace
// through a link, from a signed-in browser.
func AuthorizeSender(ctx context.Context, db bun.IDB, actor workspaceaccess.ActorFacts, workspaceID string) error {
	if actor.SessionID == "" || actor.TokenID != "" || actor.CredentialWorkspaceID != "" || actor.ExternalInstallationID != "" {
		return ErrBrowserRequired
	}
	decision, err := workspaceaccess.NewAuthorizer(db).Authorize(ctx, workspaceID, actor, workspaceaccess.LevelEdit)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrBrowserRequired
	}
	allowed, err := publicationauth.ReviewLinksAllowed(ctx, db, workspaceID)
	if err == nil && !allowed {
		return ErrNotAllowed
	}
	return err
}

// Create stores a new link and returns its secret, which is never stored. The
// caller holds the workspace fence and has authorized the sender.
func Create(ctx context.Context, tx bun.Tx, issuerID, workspaceID string, days int) (Link, string, error) {
	if days < 1 || days > MaxDays {
		return Link{}, "", errors.New("a review link lasts between 1 and 30 days")
	}
	var secret [32]byte
	if _, err := rand.Read(secret[:]); err != nil {
		return Link{}, "", err
	}
	token := hex.EncodeToString(secret[:])
	now := time.Now().UTC().Truncate(time.Microsecond)
	link := Link{ID: uuid.NewString(), WorkspaceID: workspaceID, IssuerID: issuerID, TokenHash: digest(token), CreatedAt: now, ExpiresAt: now.Add(time.Duration(days) * 24 * time.Hour)}
	if err := tx.NewSelect().Model((*models.WorkspaceMember)(nil)).Column("updated_at").Where("workspace_id = ? AND user_id = ?", workspaceID, issuerID).Scan(ctx, &link.MembershipAt); err != nil {
		return Link{}, "", err
	}
	_, err := tx.NewInsert().Model(&link).Exec(ctx)
	return link, token, err
}

// Reopen locks an existing link so a new version can be sent through it. Only a
// link its holder can still use qualifies: a stopped, expired or finished one
// never comes back.
func Reopen(ctx context.Context, tx bun.Tx, workspaceID, linkID string) (Link, error) {
	var link Link
	err := tx.NewSelect().Model(&link).Where("id = ? AND workspace_id = ?", linkID, workspaceID).For("UPDATE").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return Link{}, ErrUnavailable
	}
	if err != nil {
		return Link{}, err
	}
	status, err := link.Status(ctx, tx)
	if err == nil && status != StatusOpen {
		return Link{}, ErrUnavailable
	}
	return link, err
}

// ByToken finds the link a secret belongs to. It does not say whether the link
// can still be used; Status does.
func ByToken(ctx context.Context, db bun.IDB, token string) (Link, error) {
	hash := digest(token)
	var link Link
	err := db.NewSelect().Model(&link).Where("token_hash = ?", hash).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && subtle.ConstantTimeCompare([]byte(link.TokenHash), []byte(hash)) != 1) {
		return Link{}, ErrUnavailable
	}
	return link, err
}

// Lock takes the workspace fence, then the link, and returns the link as it is
// now. Every writer uses this order, so stopping a link and deciding through it
// cannot pass each other.
func (l Link) Lock(ctx context.Context, tx bun.Tx) (Link, error) {
	if err := organizationguard.LockWorkspace(ctx, tx, l.WorkspaceID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Link{}, ErrUnavailable
		}
		return Link{}, err
	}
	current := Link{}
	err := tx.NewSelect().Model(&current).Where("id = ?", l.ID).For("UPDATE").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return Link{}, ErrUnavailable
	}
	return current, err
}

// Status is the one rule for whether a link can be used right now.
func (l Link) Status(ctx context.Context, db bun.IDB) (string, error) {
	switch {
	case !l.RevokedAt.IsZero():
		return StatusStopped, nil
	case !l.CompletedAt.IsZero():
		return StatusFinished, nil
	case !l.ExpiresAt.After(time.Now()):
		return StatusExpired, nil
	}
	authorized, err := l.authority(ctx, db)
	if err != nil {
		return "", err
	}
	if !authorized {
		return StatusUnavailable, nil
	}
	return StatusOpen, nil
}

// authority reports whether the maker may still send posts for review. A
// changed membership ends the link for good, even if the same person returns.
func (l Link) authority(ctx context.Context, db bun.IDB) (bool, error) {
	if l.IssuerID == "" {
		return false, nil
	}
	same, err := db.NewSelect().Model((*models.WorkspaceMember)(nil)).Where("workspace_id = ? AND user_id = ? AND updated_at = ?", l.WorkspaceID, l.IssuerID, l.MembershipAt).Exists(ctx)
	if err != nil || !same {
		return false, err
	}
	decision, err := workspaceaccess.NewAuthorizer(db).AuthorizeStored(ctx, workspaceaccess.StoredAuthority{UserID: l.IssuerID, WorkspaceID: l.WorkspaceID}, workspaceaccess.LevelEdit)
	if err != nil || !decision.Allowed {
		return false, err
	}
	return publicationauth.ReviewLinksAllowed(ctx, db, l.WorkspaceID)
}

// Stop ends a link at once. Decisions already made through it stand.
func Stop(ctx context.Context, db *bun.DB, actorID, workspaceID, linkID string) error {
	return organizationguard.WithWorkspace(ctx, db, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		result, err := tx.NewUpdate().Model((*Link)(nil)).Set("revoked_at = clock_timestamp()").
			Where("id = ? AND workspace_id = ? AND revoked_at IS NULL", linkID, workspaceID).Exec(ctx)
		if err != nil {
			return err
		}
		if changed, err := result.RowsAffected(); err != nil || changed == 0 {
			return err
		}
		return Record(ctx, tx, Event{LinkID: linkID, WorkspaceID: workspaceID, Action: ActionStopped, ActorID: actorID})
	})
}

func (l Link) MarkOpened(ctx context.Context, db bun.IDB) error {
	_, err := db.NewUpdate().Model((*Link)(nil)).Set("opened_at = clock_timestamp()").Where("id = ?", l.ID).Exec(ctx)
	return err
}

// FinishIfAnswered ends the link once every version sent through it is
// approved. A request for changes keeps it open, because the next version
// comes back to the same client.
func (l Link) FinishIfAnswered(ctx context.Context, tx bun.Tx) error {
	reviews, err := l.Reviews(ctx, tx)
	if err != nil {
		return err
	}
	if len(reviews) == 0 || slices.ContainsFunc(reviews, func(review Review) bool { return review.State() != StateApproved }) {
		return nil
	}
	_, err = tx.NewUpdate().Model((*Link)(nil)).Set("completed_at = clock_timestamp()").Where("id = ? AND completed_at IS NULL", l.ID).Exec(ctx)
	return err
}

func Record(ctx context.Context, db bun.IDB, event Event) error {
	event.ID = uuid.NewString()
	event.CreatedAt = time.Now().UTC()
	_, err := db.NewInsert().Model(&event).Exec(ctx)
	return err
}

// Per-post states seen through a link.
const (
	StatePending          = "pending"
	StateApproved         = "approved"
	StateChangesRequested = "changes_requested"
	// StateUpdating means the author changed the post and has not sent the new
	// version yet. Nothing of it is shown, and the old version cannot be approved.
	StateUpdating = "updating"
)

// Review is one version sent through a link that is still its post's latest
// review. A post sent on to someone else leaves the link.
type Review struct {
	models.PublicationReview `bun:",extend"`
	PostEpoch                int    `bun:"post_epoch"`
	PostState                string `bun:"post_state"`
	Versions                 int    `bun:"versions"`
}

func (r Review) State() string {
	switch {
	case r.PostEpoch != r.Epoch || r.PostState == "needs_review":
		return StateUpdating
	case r.Decision == ActionApproved:
		return StateApproved
	case r.Decision == ActionChangesRequested:
		return StateChangesRequested
	default:
		return StatePending
	}
}

func (l Link) Reviews(ctx context.Context, db bun.IDB) ([]Review, error) {
	reviews := []Review{}
	err := db.NewSelect().Model(&reviews).
		ColumnExpr("publication_review.*").
		ColumnExpr("publication.review_epoch AS post_epoch, publication.review_state AS post_state").
		ColumnExpr("(SELECT count(*) FROM publication_reviews AS sent WHERE sent.link_id = publication_review.link_id AND sent.publication_id = publication_review.publication_id) AS versions").
		Join("JOIN publications AS publication ON publication.review_id = publication_review.id").
		Where("publication_review.link_id = ? AND publication_review.workspace_id = ?", l.ID, l.WorkspaceID).
		OrderExpr("publication.scheduled_at ASC NULLS LAST, publication_review.created_at ASC, publication_review.id ASC").
		Scan(ctx)
	return reviews, err
}

// CleanName makes a typed name safe to print beside other text: one line, no
// control characters and no direction overrides that could reorder the words
// around it. It is empty when nothing readable is left.
func CleanName(value string) string {
	visible := strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Other_Default_Ignorable_Code_Point, r) {
			return -1
		}
		return r
	}, CleanNote(value))
	name := []rune(strings.Join(strings.Fields(visible), " "))
	cleaned := strings.TrimSpace(string(name[:min(len(name), MaxName)]))
	if !strings.ContainsFunc(cleaned, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsNumber(r) }) {
		return ""
	}
	return cleaned
}

func CleanNote(value string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, value))
}
