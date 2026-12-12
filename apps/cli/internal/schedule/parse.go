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

var rfc3339 = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:?\d{2})$`)

// Parse resolves the input. Returns an error for unparseable or
// missing-time inputs unless `now`/`draft`/RFC3339 is supplied.
func Parse(input string, opts Options) (Result, error) {
	input = strings.TrimSpace(input)
	if input == "" {
		return Result{}, errors.New("empty schedule string")
	}

	if strings.ToLower(input) == "draft" {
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

	if rfc3339.MatchString(input) {
		t, err := time.Parse(time.RFC3339, input)
		if err != nil {
			return Result{}, fmt.Errorf("invalid RFC3339 timestamp: %w", err)
		}
		return result(t, "absolute")
	}

	absoluteLayouts := []string{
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
		if t, err := time.ParseInLocation(layout, input, loc); err == nil {
			return result(t, "absolute")
		}
	}

	if t, ok := parseNextWeekday(input, opts.Now, loc); ok {
		return result(t, "natural")
	}

	cfg := &dateparser.Configuration{
		CurrentTime:         opts.Now,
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

var nextWeekday = regexp.MustCompile(`(?i)^next\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$`)

func parseNextWeekday(input string, now time.Time, loc *time.Location) (time.Time, bool) {
	m := nextWeekday.FindStringSubmatch(input)
	if m == nil {
		return time.Time{}, false
	}
	weekdays := map[string]time.Weekday{
		"sunday":    time.Sunday,
		"monday":    time.Monday,
		"tuesday":   time.Tuesday,
		"wednesday": time.Wednesday,
		"thursday":  time.Thursday,
		"friday":    time.Friday,
		"saturday":  time.Saturday,
	}
	hour, err := strconv.Atoi(m[2])
	if err != nil {
		return time.Time{}, false
	}
	minute := 0
	if m[3] != "" {
		minute, err = strconv.Atoi(m[3])
		if err != nil {
			return time.Time{}, false
		}
	}
	ampm := strings.ToLower(m[4])
	if ampm == "pm" && hour < 12 {
		hour += 12
	}
	if ampm == "am" && hour == 12 {
		hour = 0
	}
	if hour > 23 || minute > 59 {
		return time.Time{}, false
	}
	base := now.In(loc)
	want := weekdays[strings.ToLower(m[1])]
	days := (int(want) - int(base.Weekday()) + 7) % 7
	if days == 0 {
		days = 7
	}
	day := base.AddDate(0, 0, days)
	return time.Date(day.Year(), day.Month(), day.Day(), hour, minute, 0, 0, loc), true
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
