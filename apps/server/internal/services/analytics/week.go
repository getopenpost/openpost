package analytics

import (
	"cmp"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/weblink"
	"golang.org/x/sync/errgroup"
)

const (
	daysPerWeek = 7
	// recentWeeks is how much of the streak a recap draws.
	recentWeeks = 12
)

var ErrInvalidWeek = errors.New("choose a day in this week or an earlier one, as YYYY-MM-DD")

// Week is one Workspace week told as facts. A fact nobody measured is absent,
// never zero.
type Week struct {
	Start    string      `json:"start" format:"date" doc:"First local day of the week"`
	End      string      `json:"end" format:"date" doc:"Last local day of the week"`
	Timezone string      `json:"timezone" doc:"IANA time zone of the local days"`
	Days     int         `json:"days" minimum:"1" maximum:"7" doc:"Days of the week that have begun. Below 7 the week is still going, and it is compared with the same days one week earlier."`
	Latest   string      `json:"latest" format:"date" doc:"Start of the current week"`
	Earliest string      `json:"earliest,omitempty" format:"date" doc:"Start of the week the first post went out. Omitted before that."`
	Sent     DayCount    `json:"sent" doc:"Posts OpenPost sent"`
	Seen     *DayCount   `json:"seen,omitempty" doc:"Times posts were seen, as the networks count it. Repeat views count, so it is not a number of people."`
	Best     *WeekBest   `json:"best,omitempty" doc:"The post that gained most in the week. It may have gone out earlier."`
	Growth   *WeekGrowth `json:"growth,omitempty" doc:"Followers gained, by network"`
	Answered *DayCount   `json:"answered,omitempty" doc:"Comments, mentions and reviews answered. Omitted when none ever arrived."`
	Streak   WeekStreak  `json:"streak"`
}

type WeekBest struct {
	PublicationID  string       `json:"publication_id,omitempty" doc:"Omitted for a post published outside OpenPost"`
	RenditionID    string       `json:"rendition_id,omitempty" doc:"The output that gained most. Omitted for a post published outside OpenPost."`
	ExternalPostID string       `json:"external_post_id,omitempty" doc:"Set only for a post published outside OpenPost"`
	ExternalURL    weblink.Link `json:"external_url,omitempty" doc:"Where to open a post published outside OpenPost"`
	Platform       string       `json:"platform"`
	Title          string       `json:"title"`
	PublishedAt    time.Time    `json:"published_at"`
	Kind           string       `json:"kind" enum:"views,engagements"`
	Gained         int64        `json:"gained" doc:"What this post gained in the week"`
	Total          int64        `json:"total" doc:"What all posts gained in the week, in the same kind"`
}

type WeekGrowth struct {
	Gained   int64           `json:"gained" doc:"Net followers gained over every measured network"`
	Networks []NetworkGrowth `json:"networks" nullable:"false" doc:"Largest gain first"`
}

type NetworkGrowth struct {
	Platform  string `json:"platform"`
	Gained    int64  `json:"gained"`
	Previous  *int64 `json:"previous,omitempty" doc:"The gain over the same span one week earlier. Omitted when it was not measured."`
	Followers int64  `json:"followers" doc:"Followers at the end of the span"`
}

type WeekStreak struct {
	Weeks   int     `json:"weeks" doc:"Weeks in a row with a post, up to this one. A current week without a post yet does not break it."`
	Longest int     `json:"longest" doc:"The longest run up to this week"`
	Recent  []int64 `json:"recent" nullable:"false" doc:"Posts per week, oldest first, ending with this week"`
}

// weekWindow is one week and the span it is compared with, all in the
// Workspace zone.
type weekWindow struct {
	start, until                 time.Time
	previousStart, previousUntil time.Time
	current                      time.Time
}

func weekStart(day time.Time, first time.Weekday) time.Time {
	back := (int(day.Weekday()) - int(first) + daysPerWeek) % daysPerWeek
	return time.Date(day.Year(), day.Month(), day.Day()-back, 0, 0, 0, 0, day.Location())
}

// newWeekWindow finds the week that holds a local date. Without a date it is
// the last whole week.
func newWeekWindow(date string, now time.Time, first time.Weekday) (weekWindow, error) {
	window := weekWindow{current: weekStart(now, first)}
	window.start = window.current.AddDate(0, 0, -daysPerWeek)
	if date != "" {
		day, err := time.ParseInLocation(time.DateOnly, date, now.Location())
		if err != nil || day.Year() < 2000 {
			return window, ErrInvalidWeek
		}
		window.start = weekStart(day, first)
		if window.start.After(window.current) {
			return window, ErrInvalidWeek
		}
	}
	window.until = window.start.AddDate(0, 0, daysPerWeek)
	if window.until.After(now) {
		window.until = now.Add(time.Nanosecond)
	}
	window.previousStart = window.start.AddDate(0, 0, -daysPerWeek)
	window.previousUntil = window.until.AddDate(0, 0, -daysPerWeek)
	return window, nil
}

// days is how many of the week's days have begun.
func (w weekWindow) days() int {
	last := w.until.Add(-time.Nanosecond).In(w.start.Location()).Format(time.DateOnly)
	return localDayIndex(w.start, last) + 1
}

// Week reads the week that holds date from stored state. It never contacts a
// network.
func (s *Service) Week(ctx context.Context, workspaceID, date string) (Week, error) {
	var workspace models.Workspace
	if err := s.db.NewSelect().Model(&workspace).Column("timezone", "week_start").Where("id = ?", workspaceID).Scan(ctx); err != nil {
		return Week{}, fmt.Errorf("load the week's workspace: %w", err)
	}
	location := resolveWorkspaceLocation(workspace.Timezone)
	first := time.Weekday(workspace.WeekStart % daysPerWeek)
	window, err := newWeekWindow(date, s.now().In(location), first)
	if err != nil {
		return Week{}, err
	}
	week := Week{
		Start: window.start.Format(time.DateOnly), End: window.start.AddDate(0, 0, daysPerWeek-1).Format(time.DateOnly),
		Timezone: location.String(), Days: window.days(), Latest: window.current.Format(time.DateOnly),
	}
	// Each read fills its own fields, so they run side by side.
	reads, readCtx := errgroup.WithContext(ctx)
	reads.Go(func() (err error) {
		week.Sent, err = CountWeek(readCtx, s.db, window.start, window.until, SentMoments(s.db, workspaceID))
		return err
	})
	reads.Go(func() error {
		return s.addStreak(readCtx, workspaceID, window, first, &week)
	})
	reads.Go(func() (err error) {
		week.Answered, err = s.weekAnswered(readCtx, workspaceID, window)
		return err
	})
	reads.Go(func() error {
		return s.addWeekResults(readCtx, workspaceID, window, &week)
	})
	var previousSeen *int64
	reads.Go(func() (err error) {
		previousSeen, err = s.previousVisibility(readCtx, workspaceID, window)
		return err
	})
	reads.Go(func() (err error) {
		week.Growth, err = s.weekGrowth(readCtx, workspaceID, window)
		return err
	})
	if err := reads.Wait(); err != nil {
		return Week{}, err
	}
	if week.Seen != nil {
		week.Seen.Previous = previousSeen
	}
	if week.Earliest == week.Start {
		// The first week ever has nothing before it.
		week.Sent.Previous = nil
	}
	return week, nil
}

func (s *Service) weekAnswered(ctx context.Context, workspaceID string, window weekWindow) (*DayCount, error) {
	arrived, err := s.db.NewSelect().Table("engagement_items").ColumnExpr("1").
		Where("workspace_id = ? AND NOT is_ours AND created_at < ?", workspaceID, window.until).Exists(ctx)
	if err != nil {
		return nil, fmt.Errorf("check the week's inbox: %w", err)
	}
	if !arrived {
		return nil, nil
	}
	answered, err := CountWeek(ctx, s.db, window.start, window.until, AnsweredMoments(s.db, workspaceID))
	return &answered, err
}

// addStreak reads every week a post went out, newest first.
func (s *Service) addStreak(ctx context.Context, workspaceID string, window weekWindow, first time.Weekday, week *Week) error {
	var rows []struct {
		Week  string `bun:"week"`
		Count int64  `bun:"count"`
	}
	err := s.db.NewSelect().TableExpr("(?) AS moment", SentMoments(s.db, workspaceID)).
		Join("CROSS JOIN LATERAL (SELECT (moment.at AT TIME ZONE ?)::date AS day) AS local", window.start.Location().String()).
		ColumnExpr("to_char(local.day - (extract(dow FROM local.day)::int - ? + 7) % 7, 'YYYY-MM-DD') AS week", int(first)).
		ColumnExpr("count(*) AS count").
		Where("moment.at < ?", window.until).
		GroupExpr("1").OrderExpr("1 DESC").Scan(ctx, &rows)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("count weeks with a post: %w", err)
	}
	week.Streak = WeekStreak{Recent: make([]int64, recentWeeks)}
	if len(rows) == 0 {
		return nil
	}
	week.Earliest = rows[len(rows)-1].Week
	counts := make(map[string]int64, len(rows))
	for _, row := range rows {
		counts[row.Week] = row.Count
	}
	run, open := 0, true
	for start := window.start; start.Format(time.DateOnly) >= week.Earliest; start = start.AddDate(0, 0, -daysPerWeek) {
		if counts[start.Format(time.DateOnly)] > 0 {
			run++
			week.Streak.Longest = max(week.Streak.Longest, run)
		} else if !start.Equal(window.current) {
			run, open = 0, false
		}
		if open {
			week.Streak.Weeks = run
		}
	}
	for index := range recentWeeks {
		start := window.start.AddDate(0, 0, -daysPerWeek*(recentWeeks-1-index))
		week.Streak.Recent[index] = counts[start.Format(time.DateOnly)]
	}
	return nil
}

// addWeekResults adds what posts gained in the week, by the same measurements
// as the Analytics charts.
func (s *Service) addWeekResults(ctx context.Context, workspaceID string, window weekWindow, week *Week) error {
	location := window.start.Location()
	engagement, _, visibility, err := s.loadDailyContentTrends(ctx, workspaceID, window.start.UTC(), window.until.UTC(), nil, location)
	if err != nil {
		return err
	}
	if len(visibility) > 0 {
		seen := DayCount{Value: trendTotal(visibility), Daily: make([]int64, daysPerWeek)}
		for _, point := range visibility {
			if day := localDayIndex(window.start, point.date); day >= 0 {
				seen.Daily[day] += point.value
			}
		}
		week.Seen = &seen
	}
	best := bestOfWeek(HeadlineViews, visibility)
	if best == nil {
		best = bestOfWeek(HeadlineEngagements, engagement)
	}
	if best == nil {
		return nil
	}
	publications, external := []string{best.PublicationID}, []string(nil)
	if best.ExternalPostID != "" {
		publications, external = nil, []string{best.ExternalPostID}
	}
	posts, err := s.loadTimelinePosts(ctx, workspaceID, publications, external)
	if err != nil || len(posts) == 0 {
		return err
	}
	best.Title, best.PublishedAt, best.ExternalURL = posts[0].Title, posts[0].PublishedAt, posts[0].ExternalURL
	week.Best = best
	return nil
}

// previousVisibility is absent when measurements do not reach back that far.
func (s *Service) previousVisibility(ctx context.Context, workspaceID string, window weekWindow) (*int64, error) {
	covered, err := s.measuredBefore(ctx, workspaceID, window.previousStart, nil)
	if err != nil || !covered {
		return nil, err
	}
	_, _, visibility, err := s.loadDailyContentTrends(ctx, workspaceID, window.previousStart.UTC(), window.previousUntil.UTC(), nil, window.start.Location())
	if err != nil || len(visibility) == 0 {
		return nil, err
	}
	total := trendTotal(visibility)
	return &total, nil
}

// weekOutput is what one output of a post gained in the week.
type weekOutput struct {
	weekOutputKey
	platform string
	gained   int64
}

type weekOutputKey struct {
	post        postRef
	renditionID string
}

// bestOfWeek ranks posts by what all their outputs gained, and names the
// output that gained most.
func bestOfWeek(kind string, days []dayGains) *WeekBest {
	outputs := map[weekOutputKey]*weekOutput{}
	posts := map[postRef]int64{}
	for _, day := range days {
		for _, gain := range day.gains {
			key := weekOutputKey{gain.post, gain.renditionID}
			if outputs[key] == nil {
				outputs[key] = &weekOutput{weekOutputKey: key, platform: gain.platform}
			}
			outputs[key].gained += gain.value
			posts[gain.post] += gain.value
		}
	}
	var winner postRef
	best := WeekBest{Kind: kind, Total: trendTotal(days)}
	for post, gained := range posts {
		if post.key() != "" && (gained > best.Gained || (gained == best.Gained && gained > 0 && post.key() < winner.key())) {
			winner, best.Gained = post, gained
		}
	}
	if winner.key() == "" {
		return nil
	}
	best.PublicationID, best.ExternalPostID = winner.publicationID, winner.externalPostID
	best.nameOutput(winner, outputs)
	return &best
}

func (b *WeekBest) nameOutput(winner postRef, outputs map[weekOutputKey]*weekOutput) {
	var top *weekOutput
	for _, output := range outputs {
		if output.post == winner && (top == nil || output.gained > top.gained ||
			(output.gained == top.gained && output.renditionID < top.renditionID)) {
			top = output
		}
	}
	b.RenditionID, b.Platform = top.renditionID, top.platform
}

// weekGrowth compares each account's last follower count in the week with its
// last one before it. An account without both is left out.
func (s *Service) weekGrowth(ctx context.Context, workspaceID string, window weekWindow) (*WeekGrowth, error) {
	accounts, _, err := s.loadOverviewAccounts(ctx, workspaceID)
	if err != nil {
		return nil, err
	}
	history, err := s.loadFollowerHistory(ctx, workspaceID, window.previousStart.AddDate(0, 0, -daysPerWeek).UTC(), window.until.UTC(), window.start.Location())
	if err != nil {
		return nil, err
	}
	start, previousStart := window.start.Format(time.DateOnly), window.previousStart.Format(time.DateOnly)
	previousEnd := window.previousStart.AddDate(0, 0, window.days()).Format(time.DateOnly)
	networks := map[string]*NetworkGrowth{}
	compared := map[string]bool{}
	for _, account := range accounts {
		// YouTube's terms keep its figures out of comparisons between networks.
		if account.Platform == "youtube" {
			continue
		}
		points := history[account.ID]
		before, after := lastBefore(points, start), lastBefore(points, "9999-12-31")
		if before == nil || after == nil || after.Date < start {
			continue
		}
		network := networks[account.Platform]
		if network == nil {
			network = &NetworkGrowth{Platform: account.Platform, Previous: new(int64)}
			networks[account.Platform], compared[account.Platform] = network, true
		}
		network.Gained += after.Value - before.Value
		network.Followers += after.Value
		from, to := lastBefore(points, previousStart), lastBefore(points, previousEnd)
		if from == nil || to == nil || to.Date < previousStart {
			compared[account.Platform] = false
			continue
		}
		*network.Previous += to.Value - from.Value
	}
	if len(networks) == 0 {
		return nil, nil
	}
	growth := &WeekGrowth{Networks: make([]NetworkGrowth, 0, len(networks))}
	for platform, network := range networks {
		if !compared[platform] {
			network.Previous = nil
		}
		growth.Gained += network.Gained
		growth.Networks = append(growth.Networks, *network)
	}
	slices.SortFunc(growth.Networks, func(a, b NetworkGrowth) int {
		return cmp.Or(cmp.Compare(b.Gained, a.Gained), cmp.Compare(a.Platform, b.Platform))
	})
	return growth, nil
}

// lastBefore is the last reading before a local date, from ascending points.
func lastBefore(points []SeriesPoint, date string) *SeriesPoint {
	for index := len(points) - 1; index >= 0; index-- {
		if points[index].Date < date {
			return &points[index]
		}
	}
	return nil
}
