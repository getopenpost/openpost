package analytics

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"time"
)

// topPostsPerSpan is how many posts the chart names behind a bar.
const topPostsPerSpan = 2

const (
	TopPostsByVisibility = "visibility"
	TopPostsByEngagement = "engagement"
)

// TopPosts names the posts that moved a chart, for each bar it draws.
type TopPosts struct {
	BestDay *TopPostsSpan  `json:"best_day,omitempty" doc:"The day the measure gained most. Omitted when no day gained anything."`
	Spans   []TopPostsSpan `json:"spans" nullable:"false" doc:"Runs of step days from the first measured day. Runs in which no post gained anything are left out."`
	Posts   []TimelinePost `json:"posts" nullable:"false" doc:"Each post named above, once"`
}

type TopPostsSpan struct {
	From   string     `json:"from" doc:"First day (YYYY-MM-DD) in the Workspace timezone"`
	To     string     `json:"to" doc:"Last day (YYYY-MM-DD) in the Workspace timezone"`
	Gained int64      `json:"gained" doc:"What every post that gained added together, including posts not listed"`
	Posts  []PostGain `json:"posts" nullable:"false" doc:"The posts that gained most, largest first"`
}

type PostGain struct {
	PublicationID  string   `json:"publication_id,omitempty" doc:"Omitted for a post published outside OpenPost"`
	ExternalPostID string   `json:"external_post_id,omitempty" doc:"Set only for a post published outside OpenPost"`
	Platforms      []string `json:"platforms" nullable:"false" doc:"Networks measured in the run, largest gain first"`
	Value          int64    `json:"value"`
}

type TopPostsOptions struct {
	Days       int
	From, To   string
	AccountIDs []string
	Measure    string
	// Step is how many days each run holds.
	Step int
}

// TopPosts reads what the Analytics chart explains when someone points at a
// bar. The overview leaves it out, so the page never waits for it.
func (s *Service) TopPosts(ctx context.Context, workspaceID string, options TopPostsOptions) (TopPosts, error) {
	location, err := s.workspaceLocation(ctx, workspaceID)
	if err != nil {
		return TopPosts{}, err
	}
	start, end, err := s.overviewRange(ctx, workspaceID, options.Days, options.From, options.To, s.now(), location)
	if err != nil {
		return TopPosts{}, err
	}
	ids, err := s.overviewFilterOwners(ctx, workspaceID, normalizedOverviewAccountIDs("", options.AccountIDs))
	if err != nil {
		return TopPosts{}, err
	}
	engagement, _, visibility, err := s.loadDailyContentTrends(ctx, workspaceID, start, end, ids, location)
	if err != nil {
		return TopPosts{}, err
	}
	days := visibility
	if options.Measure == TopPostsByEngagement {
		days = engagement
	}
	top := topPosts(days, max(options.Step, 1))
	publications, external := map[string]struct{}{}, map[string]struct{}{}
	spans := top.Spans
	if top.BestDay != nil {
		spans = append(slices.Clone(spans), *top.BestDay)
	}
	for _, span := range spans {
		for _, post := range span.Posts {
			if post.ExternalPostID != "" {
				external[post.ExternalPostID] = struct{}{}
			} else {
				publications[post.PublicationID] = struct{}{}
			}
		}
	}
	top.Posts, err = s.loadTimelinePosts(ctx, workspaceID, slices.Collect(maps.Keys(publications)), slices.Collect(maps.Keys(external)))
	return top, err
}

func topPosts(days []dayGains, step int) TopPosts {
	top := TopPosts{Spans: []TopPostsSpan{}}
	if len(days) == 0 {
		return top
	}
	var best dayGains
	for _, day := range days {
		if day.value > best.value {
			best = day
		}
	}
	if best.value > 0 {
		span := topOfSpan(best.date, best.date, []dayGains{best})
		top.BestDay = &span
	}
	from, lastDay := days[0].date, days[len(days)-1].date
	for len(days) > 0 {
		next := addDays(from, step)
		count := 0
		for count < len(days) && days[count].date < next {
			count++
		}
		if span := topOfSpan(from, min(addDays(next, -1), lastDay), days[:count]); len(span.Posts) > 0 {
			top.Spans = append(top.Spans, span)
		}
		days, from = days[count:], next
	}
	return top
}

// topOfSpan adds each post's outputs and days together. A post that only lost
// is not what moved the number, so it is neither named nor counted.
func topOfSpan(from, to string, days []dayGains) TopPostsSpan {
	posts := map[postRef]map[string]int64{}
	for _, day := range days {
		for _, gain := range day.gains {
			if posts[gain.post] == nil {
				posts[gain.post] = map[string]int64{}
			}
			posts[gain.post][gain.platform] += gain.value
		}
	}
	span := TopPostsSpan{From: from, To: to, Posts: []PostGain{}}
	for ref, platforms := range posts {
		post := PostGain{PublicationID: ref.publicationID, ExternalPostID: ref.externalPostID}
		for _, value := range platforms {
			post.Value += value
		}
		if post.Value <= 0 {
			continue
		}
		post.Platforms = slices.SortedFunc(maps.Keys(platforms), func(left, right string) int {
			return cmp.Or(cmp.Compare(platforms[right], platforms[left]), cmp.Compare(left, right))
		})
		span.Gained += post.Value
		span.Posts = append(span.Posts, post)
	}
	slices.SortFunc(span.Posts, func(left, right PostGain) int {
		return cmp.Or(cmp.Compare(right.Value, left.Value), cmp.Compare(left.PublicationID, right.PublicationID), cmp.Compare(left.ExternalPostID, right.ExternalPostID))
	})
	span.Posts = span.Posts[:min(len(span.Posts), topPostsPerSpan)]
	return span
}

// addDays moves a date the database wrote, so it always parses.
func addDays(date string, days int) string {
	day, _ := time.Parse(time.DateOnly, date)
	return day.AddDate(0, 0, days).Format(time.DateOnly)
}
