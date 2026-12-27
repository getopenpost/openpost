package analytics

import (
	"slices"
	"time"

	"github.com/openpost/backend/internal/platform"
)

const (
	// postingTimesMinimumPosts is the least number of comparable posts that says
	// anything about when to post.
	postingTimesMinimumPosts = 10
	// postingDayMinimumPosts keeps a weekday's result from resting on one good post.
	postingDayMinimumPosts = 3
)

// PostingTime is what the posts published in one Workspace-local hour of the
// week usually got.
type PostingTime struct {
	Weekday int   `json:"weekday" minimum:"0" maximum:"6" doc:"Workspace-local day, 0=Sunday to 6=Saturday"`
	Hour    int   `json:"hour" minimum:"0" maximum:"23" doc:"Workspace-local hour"`
	Posts   int   `json:"posts" doc:"Comparable posts published in this hour"`
	Typical int64 `json:"typical" doc:"Median result of those posts, adding each post's destinations together"`
	// Accounts differ in size, so times compare by each post's share of its own
	// account's usual result rather than by raw counts.
	OfUsual float64 `json:"of_usual" doc:"Median of each post's result divided by what its account usually gets. 1 is the usual result."`
}

// PostingDay is the same comparison for a whole weekday.
type PostingDay struct {
	Weekday int     `json:"weekday" minimum:"0" maximum:"6" doc:"Workspace-local day, 0=Sunday to 6=Saturday"`
	Posts   int     `json:"posts"`
	OfUsual float64 `json:"of_usual"`
}

type PostingTimes struct {
	Posts    int           `json:"posts" doc:"Posts in the range that can be compared with their account's usual result"`
	Required int           `json:"required" doc:"Comparable posts needed before times are returned"`
	Times    []PostingTime `json:"times" doc:"Hours with at least one comparable post. Empty when there are too few posts."`
	Days     []PostingDay  `json:"days" doc:"Weekdays with enough posts to compare, best first"`
}

// comparableResult is the number a post is ranked by, with the kind of count it
// is: impressions and views never share a usual result.
func comparableResult(item ContentOverview, order string) (int64, string, bool) {
	if order == "engagement" {
		values := compatibleContentValues(item.Metrics, item.MetricMetadata)
		return platform.EngagementTotal(values), "engagement", platform.HasEngagementMetric(values)
	}
	if item.Visibility == nil {
		return 0, "", false
	}
	return item.Visibility.Value, item.Visibility.Metric + "/" + item.Visibility.Basis, true
}

// usualKey keeps kinds of counts apart, because each has its own usual result.
type usualKey struct{ account, kind string }

func usualResults(population []ContentOverview, order string) map[usualKey]float64 {
	results := map[usualKey][]int64{}
	for _, item := range population {
		if value, kind, ok := comparableResult(item, order); ok {
			key := usualKey{item.AccountID, kind}
			results[key] = append(results[key], value)
		}
	}
	usual := map[usualKey]float64{}
	for key, values := range results {
		// The post itself is one of these, so ask for one more than the others need.
		if len(values) > usualMinimumPosts {
			usual[key] = medianOf(values)
		}
	}
	return usual
}

// comparedPost is one post with every output's share of its account's usual result.
type comparedPost struct {
	at     time.Time
	total  int64
	shares []float64
}

func comparePosts(content []ContentOverview, usual map[usualKey]float64, order string, location *time.Location) map[string]*comparedPost {
	posts := map[string]*comparedPost{}
	for _, item := range content {
		value, kind, ok := comparableResult(item, order)
		base := usual[usualKey{item.AccountID, kind}]
		if !ok || base <= 0 {
			continue
		}
		entry := posts[contentPost(item).key()]
		if entry == nil {
			entry = &comparedPost{at: item.PublishedAt.In(location)}
			posts[contentPost(item).key()] = entry
		}
		entry.total += value
		entry.shares = append(entry.shares, float64(value)/base)
	}
	return posts
}

// buildPostingTimes groups the range's posts by the hour of the week they went
// out. Population is every post its accounts' usual results rest on.
func buildPostingTimes(content, population []ContentOverview, order string, location *time.Location) PostingTimes {
	result := PostingTimes{Required: postingTimesMinimumPosts, Times: []PostingTime{}, Days: []PostingDay{}}
	if order != "engagement" {
		order = "visibility"
	}
	posts := comparePosts(content, usualResults(population, order), order, location)
	result.Posts = len(posts)
	if result.Posts < postingTimesMinimumPosts {
		return result
	}

	type bucket struct {
		totals []int64
		shares []float64
	}
	hours := map[[2]int]*bucket{}
	days := map[int][]float64{}
	for _, entry := range posts {
		share := medianOf(entry.shares)
		weekday := int(entry.at.Weekday())
		slot := [2]int{weekday, entry.at.Hour()}
		if hours[slot] == nil {
			hours[slot] = &bucket{}
		}
		hours[slot].totals = append(hours[slot].totals, entry.total)
		hours[slot].shares = append(hours[slot].shares, share)
		days[weekday] = append(days[weekday], share)
	}
	for slot, found := range hours {
		result.Times = append(result.Times, PostingTime{
			Weekday: slot[0], Hour: slot[1], Posts: len(found.totals),
			Typical: int64(medianOf(found.totals)), OfUsual: medianOf(found.shares),
		})
	}
	slices.SortFunc(result.Times, func(left, right PostingTime) int {
		return (left.Weekday*24 + left.Hour) - (right.Weekday*24 + right.Hour)
	})
	for weekday, shares := range days {
		if len(shares) >= postingDayMinimumPosts {
			result.Days = append(result.Days, PostingDay{Weekday: weekday, Posts: len(shares), OfUsual: medianOf(shares)})
		}
	}
	slices.SortFunc(result.Days, func(left, right PostingDay) int {
		switch {
		case left.OfUsual > right.OfUsual:
			return -1
		case left.OfUsual < right.OfUsual:
			return 1
		default:
			return left.Weekday - right.Weekday
		}
	})
	return result
}

func medianOf[T int64 | float64](values []T) float64 {
	sorted := slices.Clone(values)
	slices.Sort(sorted)
	middle := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return float64(sorted[middle])
	}
	return (float64(sorted[middle-1]) + float64(sorted[middle])) / 2
}
