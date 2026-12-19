// Package schedule parses CLI schedule input in the workspace or profile timezone.
package schedule

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/markusmobius/go-dateparser"
)

type Options struct {
	Now               time.Time      // when the user typed it (for "2pm")
	DefaultLocation   *time.Location // flag or profile timezone
	WorkspaceTimezone string         // IANA name; takes precedence over DefaultLocation if non-empty
	AllowPast         bool           // permit times in the past (for testing/back-dating)
}

type Result struct {
	Time     time.Time
	Source   string // "absolute" | "natural" | "alias"
	Original string
	Warning  string
}

var (
	offsetTimestamp = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2}(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$`)
	isoLocal        = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?$`)
	relativeClock   = regexp.MustCompile(`(?i)^(today|tomorrow|(?:next\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$`)
)

// Parse resolves the input in the workspace or profile timezone unless it includes an offset.
func Parse(input string, opts Options) (Result, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return Result{}, errors.New("empty schedule string")
	}

	if strings.EqualFold(input, "draft") {
		return Result{Source: "alias", Original: input}, nil
	}

	if strings.EqualFold(input, "now") {
		now := opts.Now
		if now.IsZero() {
			now = time.Now()
		}
		return Result{Time: now.Truncate(time.Minute).Add(time.Minute), Source: "alias", Original: input}, nil
	}

	result := func(t time.Time, source string) (Result, error) {
		if !opts.AllowPast && !opts.Now.IsZero() && t.Before(opts.Now) {
			return Result{}, fmt.Errorf("scheduled time %s is in the past", t.Format(time.RFC3339))
		}
		return Result{Time: t, Source: source, Original: input}, nil
	}

	if parts := offsetTimestamp.FindStringSubmatch(input); parts != nil {
		t, err := parseOffsetTimestamp(parts)
		if err != nil {
			return Result{}, fmt.Errorf("invalid RFC3339 timestamp: %w", err)
		}
		return result(t, "absolute")
	}

	absoluteLayouts := []string{
		"2006-01-02T15:04",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04",
		"2006-01-02 15:04:05",
		"2006-01-02",
		"02-01-2006 15:04",
		"02/01/2006 15:04",
		"02-01-2006",
		"02/01/2006",
	}
	loc := pickLocation(opts)
	for _, layout := range absoluteLayouts {
		if wall, err := time.Parse(layout, input); err == nil {
			t, err := localTime(wall, loc)
			if err != nil {
				return Result{}, err
			}
			return result(t, "absolute")
		}
	}

	// Do not let the natural-language parser swap invalid ISO months and days.
	if isoLocal.MatchString(input) {
		return Result{}, fmt.Errorf("invalid date or time %q", input)
	}

	now := opts.Now.In(loc)
	if now.IsZero() {
		now = time.Now().In(loc)
	}
	if parts := relativeClock.FindStringSubmatch(input); parts != nil {
		t, err := parseRelativeClock(parts, now)
		if err != nil {
			return Result{}, err
		}
		return result(t, "natural")
	}

	cfg := &dateparser.Configuration{
		CurrentTime:         now,
		DefaultTimezone:     loc,
		PreferredDateSource: dateparser.Future,
	}
	parsed, err := dateparser.Parse(cfg, input)
	if err != nil {
		return Result{}, fmt.Errorf("could not parse %q: %w", input, err)
	}
	if lower := strings.ToLower(input); lower == "tomorrow" || lower == "today" {
		return Result{}, fmt.Errorf("%q has no time; use something like --schedule \"%s 2pm\"", input, lower)
	}

	return result(parsed.Time, "natural")
}

func pickLocation(opts Options) *time.Location {
	if opts.WorkspaceTimezone != "" {
		if loc, err := time.LoadLocation(opts.WorkspaceTimezone); err == nil {
			return loc
		}
	}
	if opts.DefaultLocation != nil {
		return opts.DefaultLocation
	}
	return time.Local
}

func parseOffsetTimestamp(parts []string) (time.Time, error) {
	date, clock, seconds, zone := parts[1], parts[2], parts[3], parts[4]
	if seconds == "" {
		seconds = ":00"
	}
	if len(zone) == 5 {
		zone = zone[:3] + ":" + zone[3:]
	}
	// time.Parse accepts and normalizes offset hours of 24 and minutes of 60.
	if zone != "Z" && (zone[1:3] > "23" || zone[4:] > "59") {
		return time.Time{}, fmt.Errorf("invalid timezone offset %q", zone)
	}
	return time.Parse(time.RFC3339, date+"T"+clock+seconds+zone)
}

// Keep the requested clock separate until timezone conversion, since time.Date
// silently shifts nonexistent local times during a daylight saving transition.
func localTime(wall time.Time, loc *time.Location) (time.Time, error) {
	t := time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), wall.Nanosecond(), loc)
	if t.Format(time.DateTime) != wall.Format(time.DateTime) {
		return time.Time{}, fmt.Errorf("%s does not exist in %s", wall.Format(time.DateTime), loc)
	}
	return t, nil
}

func parseRelativeClock(parts []string, now time.Time) (time.Time, error) {
	hour, _ := strconv.Atoi(parts[2])
	minute, _ := strconv.Atoi(parts[3])
	ampm := strings.ToLower(parts[4])
	if hour > 23 || minute > 59 || (ampm != "" && (hour < 1 || hour > 12)) {
		return time.Time{}, fmt.Errorf("invalid time in %q", parts[0])
	}
	if ampm == "pm" && hour < 12 {
		hour += 12
	}
	if ampm == "am" && hour == 12 {
		hour = 0
	}

	days := 0
	switch day := strings.ToLower(parts[1]); day {
	case "today":
	case "tomorrow":
		days = 1
	default:
		// "Monday" can be later today. "Next Monday" always skips today.
		if strings.HasPrefix(day, "next") || hour*60+minute <= now.Hour()*60+now.Minute() {
			days = 1
		}
		for ; days < 7; days++ {
			weekday := (now.Weekday() + time.Weekday(days)) % 7
			if strings.HasSuffix(day, strings.ToLower(weekday.String())) {
				break
			}
		}
	}
	wall := time.Date(now.Year(), now.Month(), now.Day()+days, hour, minute, 0, 0, time.UTC)
	return localTime(wall, now.Location())
}

// MustLoadLocation wraps time.LoadLocation with a sensible fallback.
func MustLoadLocation(name string) *time.Location {
	if name == "" {
		return time.Local
	}
	loc, err := time.LoadLocation(name)
	if err != nil {
		return time.Local
	}
	return loc
}
