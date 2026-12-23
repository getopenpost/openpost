package analytics

import (
	"context"
	"time"
)

// followerPeriods are the readings of a range and of the one before it, which
// starts a day early so its first change is known.
type followerPeriods struct {
	current, earlier map[string][]SeriesPoint
	previousStart    time.Time
}

func (s *Service) loadFollowerPeriods(ctx context.Context, workspaceID string, start, end time.Time, location *time.Location) (followerPeriods, error) {
	current, err := s.loadFollowerHistory(ctx, workspaceID, start, end, location)
	if err != nil {
		return followerPeriods{}, err
	}
	previousStart := start.Add(-end.Sub(start))
	earlier, err := s.loadFollowerHistory(ctx, workspaceID, previousStart.AddDate(0, 0, -1), start, location)
	return followerPeriods{current: current, earlier: earlier, previousStart: previousStart}, err
}

// followerBaselines picks each account's last reading before the range. Only a
// reading from the day before, or from earlier on the first day, counts: an
// older one would credit the range with followers gained before it.
func followerBaselines(earlier map[string][]SeriesPoint, start time.Time, location *time.Location) map[string]*SeriesPoint {
	dayBefore := start.In(location).AddDate(0, 0, -1).Format(time.DateOnly)
	baselines := make(map[string]*SeriesPoint, len(earlier))
	for accountID, points := range earlier {
		if last := points[len(points)-1]; last.Date >= dayBefore {
			baselines[accountID] = &last
		}
	}
	return baselines
}

// followerReadings are the counts an account's changes are measured between.
func followerReadings(account AccountOverview) []SeriesPoint {
	if account.followerBaseline == nil {
		return account.FollowerSeries
	}
	return append([]SeriesPoint{*account.followerBaseline}, account.FollowerSeries...)
}

// followerDelta is the net change over the range, or nil without two readings.
func followerDelta(account AccountOverview) *int64 {
	readings := followerReadings(account)
	if len(account.FollowerSeries) == 0 || len(readings) < 2 {
		return nil
	}
	delta := readings[len(readings)-1].Value - readings[0].Value
	return &delta
}

// dailyFollowerTrend is each account's change from its previous reading. An
// account's first reading has none, so connecting one never looks like growth.
func dailyFollowerTrend(accounts []AccountOverview) []DailyBreakdownPoint {
	byDate := map[string][]DailyBreakdownItem{}
	for _, account := range accounts {
		readings := followerReadings(account)
		for index := 1; index < len(readings); index++ {
			previous, current := readings[index-1], readings[index]
			item := DailyBreakdownItem{
				AccountID: account.ID, Key: account.ID, Label: account.Username, Platform: account.Platform,
				Value: current.Value - previous.Value,
			}
			if !consecutiveDates(previous.Date, current.Date) {
				item.Since = previous.Date
			}
			byDate[current.Date] = append(byDate[current.Date], item)
		}
	}
	return orderedDailyBreakdown(byDate)
}

// consecutiveDates says whether no calendar day lies between two dates.
func consecutiveDates(earlier, later string) bool {
	date, err := time.Parse(time.DateOnly, earlier)
	return err == nil && later <= date.AddDate(0, 0, 1).Format(time.DateOnly)
}

// followerPeriodTotal compares the range's net change with the period before
// it. Previous stays unknown unless every counted account was read over that
// whole period, so both numbers describe the same accounts.
func followerPeriodTotal(accounts []AccountOverview, earlier map[string][]SeriesPoint, previousStart time.Time, location *time.Location) *PeriodTotal {
	previousDay := previousStart.In(location).Format(time.DateOnly)
	var total *PeriodTotal
	var previous int64
	covered := true
	for _, account := range accounts {
		if account.FollowerDelta == nil {
			continue
		}
		if total == nil {
			total = &PeriodTotal{}
		}
		total.Value += *account.FollowerDelta
		points := earlier[account.ID]
		if account.followerBaseline == nil || len(points) < 2 || points[0].Date > previousDay {
			covered = false
			continue
		}
		previous += account.followerBaseline.Value - points[0].Value
	}
	if total != nil && covered {
		total.Previous = &previous
	}
	return total
}
