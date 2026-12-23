package analytics

import (
	"context"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

// DayCount is how often something happened in a run of local days, and in the
// run before it.
type DayCount struct {
	Value    int64   `json:"value"`
	Previous *int64  `json:"previous,omitempty" doc:"The same span one week earlier. Omitted when there is nothing to compare with."`
	Daily    []int64 `json:"daily" nullable:"false" doc:"One number per local day, oldest first"`
}

// SentMoments lists when each post went out, as the column "at".
func SentMoments(db bun.IDB, workspaceID string) *bun.SelectQuery {
	return db.NewSelect().Table("publications").
		ColumnExpr("COALESCE(actual_run_at, scheduled_at, updated_at) AS at").
		Where("workspace_id = ? AND status = ?", workspaceID, models.PublicationStatusPublished)
}

// AnsweredMoments lists when each comment, mention or review was answered, as
// the column "at".
func AnsweredMoments(db bun.IDB, workspaceID string) *bun.SelectQuery {
	return db.NewSelect().Table("engagement_items").
		ColumnExpr("replied_at AS at").
		Where("workspace_id = ? AND NOT is_ours AND replied_at IS NOT NULL", workspaceID)
}

// CountWeek counts moments per local day in the seven days from start, up to
// until, and in the same span one week earlier. start is a local midnight, and
// both times carry the Workspace zone, so weeks stay whole across clock changes.
func CountWeek(ctx context.Context, db bun.IDB, start, until time.Time, moments *bun.SelectQuery) (DayCount, error) {
	count := DayCount{Daily: make([]int64, daysPerWeek)}
	previousStart, previousUntil := start.AddDate(0, 0, -daysPerWeek), until.AddDate(0, 0, -daysPerWeek)
	var rows []struct {
		Day   string `bun:"day"`
		Count int64  `bun:"count"`
	}
	err := db.NewSelect().TableExpr("(?) AS moment", moments).
		ColumnExpr("CASE WHEN moment.at < ? THEN '' ELSE to_char(moment.at AT TIME ZONE ?, 'YYYY-MM-DD') END AS day", start, start.Location().String()).
		ColumnExpr("count(*) AS count").
		Where("(moment.at >= ? AND moment.at < ?) OR (moment.at >= ? AND moment.at < ?)", start, until, previousStart, previousUntil).
		GroupExpr("1").Scan(ctx, &rows)
	if err != nil {
		return count, fmt.Errorf("count moments of the week: %w", err)
	}
	previous := int64(0)
	for _, row := range rows {
		if row.Day == "" {
			previous = row.Count
			continue
		}
		count.Value += row.Count
		if day := localDayIndex(start, row.Day); day >= 0 {
			count.Daily[day] = row.Count
		}
	}
	count.Previous = &previous
	return count, nil
}

// localDayIndex is the position of a local date in the week from start, or -1.
func localDayIndex(start time.Time, date string) int {
	for day := range daysPerWeek {
		if start.AddDate(0, 0, day).Format(time.DateOnly) == date {
			return day
		}
	}
	return -1
}
