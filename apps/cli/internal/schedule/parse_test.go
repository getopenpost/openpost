package schedule

import (
	"testing"
	"time"
)

func TestParseNaturalLanguageSchedule(t *testing.T) {
	t.Parallel()
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 6, 15, 10, 30, 45, 0, loc)

	tests := []struct {
		name    string
		input   string
		want    time.Time
		source  string
		wantErr bool
	}{
		{
			name:   "tomorrow 2pm",
			input:  "tomorrow 2pm",
			want:   time.Date(2026, 6, 16, 14, 0, 0, 0, loc),
			source: "natural",
		},
		{
			name:   "in 3 hours",
			input:  "in 3 hours",
			want:   now.Add(3 * time.Hour),
			source: "natural",
		},
		{
			name:   "later today by weekday",
			input:  "Monday 2pm",
			want:   time.Date(2026, 6, 15, 14, 0, 0, 0, loc),
			source: "natural",
		},
		{
			name:   "earlier today by weekday rolls forward",
			input:  "Monday 9am",
			want:   time.Date(2026, 6, 22, 9, 0, 0, 0, loc),
			source: "natural",
		},
		{
			name:   "next monday 9am",
			input:  "next monday 9am",
			want:   time.Date(2026, 6, 22, 9, 0, 0, 0, loc),
			source: "natural",
		},
		{
			name:   "RFC3339 passthrough",
			input:  "2026-06-20T14:00:00-04:00",
			want:   time.Date(2026, 6, 20, 14, 0, 0, 0, loc),
			source: "absolute",
		},
		{
			name:   "now alias",
			input:  "now",
			want:   now.Truncate(time.Minute).Add(time.Minute),
			source: "alias",
		},
		{
			name:   "draft alias",
			input:  "draft",
			want:   time.Time{},
			source: "alias",
		},
		{
			name:    "past time rejected",
			input:   "2026-06-14T14:00:00-04:00",
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := Parse(tt.input, Options{Now: now, WorkspaceTimezone: "America/New_York"})
			if tt.wantErr {
				if err == nil {
					t.Fatal("expected error, got nil")
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.Source != tt.source {
				t.Fatalf("source = %q, want %q", got.Source, tt.source)
			}
			if !got.Time.Equal(tt.want) {
				t.Fatalf("time = %s, want %s", got.Time, tt.want)
			}
		})
	}
}

func TestParseWorkspaceSchedule(t *testing.T) {
	t.Parallel()
	opts := Options{
		Now:               time.Date(2026, 3, 8, 4, 30, 0, 0, time.UTC), // Saturday 23:30 in New York
		DefaultLocation:   time.UTC,
		WorkspaceTimezone: "America/New_York",
	}
	for input, want := range map[string]string{
		"2026-03-08 02:30 -0500":        "2026-03-08T07:30:00Z",
		"2026-03-08T02:30:00.125-05:00": "2026-03-08T07:30:00.125Z",
		"2026-03-08T02:30:00-05:00":     "2026-03-08T07:30:00Z",
		"2026-03-08T02:30-0500":         "2026-03-08T07:30:00Z",
		"2026-03-09T02:30Z":             "2026-03-09T02:30:00Z",
		"2026-03-08 03:30":              "2026-03-08T07:30:00Z",
		"tomorrow 2pm":                  "2026-03-08T18:00:00Z",
		"in 3 hours":                    "2026-03-08T07:30:00Z",
		"Sunday 10am":                   "2026-03-08T14:00:00Z",
	} {
		got, err := Parse(input, opts)
		if err != nil || got.Time.UTC().Format(time.RFC3339Nano) != want {
			t.Errorf("%q = %s, %v, want %s", input, got.Time, err, want)
		}
	}
	for _, input := range []string{
		"2026-03-08 02:30", "08/03/2026 02:30", "next Sunday 2:30am", "tomorrow 2:30am",
		"2027-02-29", "2026-13-06 09:00", "31/04/2026 14:00", "next Monday 13pm",
		"2026-03-10T12:00:00+12:60", "2026-03-10T12:00:00+24:00",
	} {
		if got, err := Parse(input, opts); err == nil {
			t.Errorf("%q unexpectedly resolved to %s", input, got.Time)
		}
	}
}
