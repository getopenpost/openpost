// Package contentfreshness evaluates published wording, never the truth of an offer or claim.
package contentfreshness

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/uptrace/bun"
)

const (
	rubricVersion = "freshness-v1"
	ttl           = 24 * time.Hour
)

var ErrNotFound = errors.New("published rendition not found")

type ContentFreshness struct {
	Freshness   string    `json:"freshness" enum:"evergreen,time_sensitive,historical,uncertain"`
	EvaluatedAt time.Time `json:"evaluated_at"`
}

type assessment struct {
	bun.BaseModel             `bun:"table:content_freshness_assessments"`
	WorkspaceID               string `bun:",pk"`
	RenditionID               string `bun:",pk"`
	ContentFingerprint        string
	ContentFreshness          `bun:"embed:"`
	FreshnessProbability      float64
	ContainsExpiryLanguage    bool
	ContainsExpiryProbability float64
	EventDependent            bool
	EventDependentProbability float64
	DeterministicPastDate     bool
	Model                     string
	RubricVersion             string
	PublishedAt               time.Time
	UpdatedAt                 time.Time
	WorkspaceTimezone         string
}

type Service struct {
	db        *bun.DB
	evaluator ai.Evaluator
	model     string
}

func NewService(db *bun.DB, evaluator ai.Evaluator, model string) *Service {
	return &Service{db: db, evaluator: evaluator, model: model}
}

type source struct {
	RenditionID string
	PublishedAt time.Time
	Timezone    string
	Text        string
}

// Published segment bodies contain the projected variant, including joined
// sources. Only fall back to older single-body storage when there are no segments.
func sources(db *bun.DB, workspaceID string) *bun.SelectQuery {
	return db.NewSelect().TableExpr("renditions AS r").
		Join("JOIN publications AS p ON p.id = r.publication_id").
		Join("JOIN workspaces AS w ON w.id = p.workspace_id").
		Where("w.id = ? AND r.status = ?", workspaceID, models.RenditionStatusPublished).
		ColumnExpr("r.id AS rendition_id, COALESCE(p.actual_run_at, r.updated_at) AS published_at, w.timezone").
		ColumnExpr(`COALESCE(
   (SELECT string_agg(concat_ws(E'\n', s.title, s.body, s.description), E'\n' ORDER BY s.position)
    FROM rendition_segments s WHERE s.rendition_id = r.id AND s.status = ?),
   NULLIF(trim(concat_ws(E'\n', NULLIF(r.title,''), NULLIF(r.body,''), NULLIF(r.description,''))), ''),
   NULLIF(p.source_text, ''), p.source_content) AS text`, models.RenditionStatusPublished)
}

func (src source) fingerprint() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(src.Text)))
}

func (src source) location() *time.Location {
	if src.Timezone != "Local" {
		if zone, err := time.LoadLocation(src.Timezone); err == nil {
			return zone
		}
	}
	return time.UTC
}

type storedSource struct {
	source             `bun:"embed:"`
	ContentFingerprint string
	WorkspaceTimezone  string
	CheckedPublication time.Time
	ContentFreshness   `bun:"embed:"`
}

// Stored validates cached results for a whole Analytics page in one read.
// A new Workspace day invalidates relative dates even when less than 24h elapsed.
func Stored(ctx context.Context, db *bun.DB, workspaceID string, ids []string, now time.Time) (map[string]*ContentFreshness, error) {
	out := make(map[string]*ContentFreshness)
	if len(ids) == 0 {
		return out, nil
	}
	var rows []storedSource
	err := sources(db, workspaceID).
		Join("JOIN content_freshness_assessments AS a ON a.rendition_id = r.id AND a.workspace_id = w.id").
		ColumnExpr("a.content_fingerprint, a.workspace_timezone, a.published_at AS checked_publication, a.freshness, a.evaluated_at").
		Where("r.id IN (?) AND a.rubric_version = ?", bun.List(ids), rubricVersion).
		Where("a.evaluated_at > ? AND a.evaluated_at <= ?", now.Add(-ttl), now).Scan(ctx, &rows)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		zone := row.location()
		if row.WorkspaceTimezone == zone.String() && row.PublishedAt.Equal(row.CheckedPublication) &&
			row.EvaluatedAt.In(zone).Format(time.DateOnly) == now.In(zone).Format(time.DateOnly) && row.ContentFingerprint == row.fingerprint() {
			out[row.RenditionID] = &row.ContentFreshness
		}
	}
	return out, nil
}

func (s *Service) Check(ctx context.Context, workspaceID, publicationID, renditionID, userID string, now time.Time) (ContentFreshness, error) {
	var src source
	err := sources(s.db, workspaceID).Where("p.id = ? AND r.id = ?", publicationID, renditionID).Scan(ctx, &src)
	if errors.Is(err, sql.ErrNoRows) {
		return ContentFreshness{}, ErrNotFound
	}
	if err != nil {
		return ContentFreshness{}, err
	}
	if strings.TrimSpace(src.Text) == "" {
		return ContentFreshness{}, ai.ErrDecisionUnavailable
	}
	cached, err := Stored(ctx, s.db, workspaceID, []string{renditionID}, now)
	if err != nil {
		return ContentFreshness{}, err
	}
	if result, ok := cached[renditionID]; ok {
		return *result, nil
	}
	zone := src.location()
	request, err := questions(s.model, src.Text, src.PublishedAt.In(zone), now.In(zone))
	if err != nil {
		return ContentFreshness{}, err
	}
	identity := aiusage.DecisionIdentity{
		WorkspaceID: workspaceID, UserID: userID, Feature: "content_freshness", Operation: "check",
		AttemptKey: uuid.NewString(), ParentReceipt: renditionID, RubricVersion: rubricVersion,
	}
	result, err := aiusage.NewService(s.db).Evaluate(ctx, identity, s.evaluator, request)
	if err != nil {
		return ContentFreshness{}, err
	}
	record, err := classify(result, src.Text, now.In(zone))
	if err != nil {
		return ContentFreshness{}, err
	}
	record.WorkspaceID, record.RenditionID = workspaceID, renditionID
	record.PublishedAt, record.WorkspaceTimezone = src.PublishedAt, zone.String()
	record.ContentFingerprint = src.fingerprint()
	record.Model = result.Model
	if record.Model == "" {
		record.Model = s.model
	}
	record.RubricVersion = rubricVersion
	record.UpdatedAt = now.UTC()
	_, err = s.db.NewInsert().Model(&record).
		On("CONFLICT (workspace_id, rendition_id) DO UPDATE").
		Where("assessment.evaluated_at <= EXCLUDED.evaluated_at").Exec(ctx)
	return record.ContentFreshness, err
}
