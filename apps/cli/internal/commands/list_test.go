package commands

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"testing"
)

func TestFilteredListPages(t *testing.T) {
	for _, tc := range []struct {
		name, path string
		args       []string
		query      string
		body       string
		headers    map[string]string
		want       string
	}{
		{
			"posts", "publications",
			[]string{"post", "list", "--activity-bucket", "published", "--platform", "threads", "--search", "launch & café", "--created-from", "2026-07-01T10:00:00+01:00", "--created-before", "2026-08-01T00:00:00Z", "--limit", "1"},
			"workspace_id=w&activity_bucket=published&platform=threads&search=launch+%26+caf%C3%A9&created_from=2026-07-01T10:00:00%2B01:00&created_before=2026-08-01T00:00:00Z&limit=1",
			`[{"id":"p"}]`,
			map[string]string{"X-Has-More": "true", "X-Next-Cursor": "more+/=", "X-Next-Offset": "1", "X-Total-Count": "5", "X-Limit": "1"},
			`{"next_cursor":"more+/=","next_offset":1,"total":5,"has_more":true,"limit":1,"offset":0}`,
		},
		{
			"posts continuation", "publications",
			[]string{"post", "list", "--cursor", "more+/="},
			"workspace_id=w&cursor=more%2B%2F%3D&limit=50", `[{"id":"p"}]`,
			map[string]string{"X-Has-More": "false", "X-Next-Offset": "1", "X-Total-Count": "2", "X-Limit": "50"},
			`{"total":2,"has_more":false,"limit":50}`,
		},
		{
			"calendar", "publications",
			[]string{"post", "list", "--calendar-order", "--calendar-from", "2026-07-01T00:00:00Z", "--calendar-before", "2026-08-01T00:00:00Z", "--offset", "3", "--limit", "1"},
			"workspace_id=w&calendar_order=true&calendar_from=2026-07-01T00:00:00Z&calendar_before=2026-08-01T00:00:00Z&offset=3&limit=1",
			`[{"id":"p"}]`,
			map[string]string{"X-Has-More": "true", "X-Next-Offset": "4", "X-Total-Count": "8", "X-Offset": "3", "X-Limit": "1"},
			`{"next_offset":4,"total":8,"has_more":true,"limit":1,"offset":3}`,
		},
		{
			"jobs", "jobs",
			[]string{"jobs", "list", "--cursor", "jobs&next", "--category", "publishing", "--run-from", "2026-07-01T00:00:00Z", "--run-before", "2026-08-01T00:00:00Z", "--status", "processing", "--limit", "1"},
			"workspace_id=w&cursor=jobs%26next&category=publishing&run_from=2026-07-01T00:00:00Z&run_before=2026-08-01T00:00:00Z&status=processing&limit=1",
			`[{"id":"p"}]`,
			map[string]string{"X-Has-More": "true", "X-Next-Cursor": "jobs-more", "X-Next-Offset": "1", "X-Total-Count": "0", "X-Limit": "1"},
			`{"next_cursor":"jobs-more","has_more":true,"limit":1}`,
		},
		{
			"media", "media",
			[]string{
				"media", "list", "--limit", "1", "--offset", "2", "--search", "a+b",
				"--filter", "favorites", "--sort", "recently_used", "--type", "image", "--source", "upload",
				"--asset-kind", "all", "--lifecycle", "trash", "--aspect", "portrait", "--tag-ids", "one,two",
				"--min-width", "10", "--max-width", "200", "--min-height", "20", "--max-height", "400",
				"--date-from", "2026-01-01", "--date-to", "2026-01-31",
			},
			"workspace_id=w&limit=1&offset=2&search=a%2Bb&filter=favorites&sort=recently_used&type=image&source=upload&asset_kind=all&lifecycle=trash&aspect=portrait&tag_ids=one,two&min_width=10&max_width=200&min_height=20&max_height=400&date_from=2026-01-01&date_to=2026-01-31",
			`{"media":[{"id":"p"}],"total":4}`, nil,
			`{"total":4,"has_more":true,"next_offset":3,"limit":1,"offset":2}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			query, err := url.ParseQuery(tc.query)
			if err != nil {
				t.Fatal(err)
			}
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/api/v1/workspaces":
					_, _ = w.Write([]byte(`[{"id":"w","name":"Production"}]`))
				case "/api/v1/" + tc.path:
					if r.Method != "GET" || !reflect.DeepEqual(r.URL.Query(), query) {
						t.Errorf("unexpected request %s %s", r.Method, r.URL)
					}
					for k, v := range tc.headers {
						w.Header().Set(k, v)
					}
					_, _ = w.Write([]byte(tc.body))
				default:
					http.NotFound(w, r)
				}
			}))
			defer srv.Close()
			args := []string{"--instance", srv.URL, "--workspace", "Production", "--token", "op_cli_test"}
			args = append(args, tc.args...)
			out, err := executeRootCaptureStdout(t, append(args, "--page")...)
			if err != nil {
				t.Fatal(err)
			}
			var got, want map[string]any
			if err := json.Unmarshal([]byte(out), &got); err != nil {
				t.Fatal(err)
			}
			if err := json.Unmarshal([]byte(tc.want), &want); err != nil {
				t.Fatal(err)
			}
			items, _ := got["items"].([]any)
			if len(items) != 1 || items[0].(map[string]any)["id"] != "p" {
				t.Fatalf("items = %v", items)
			}
			delete(got, "items")
			if !reflect.DeepEqual(got, want) {
				t.Errorf("page = %v, want %v", got, want)
			}
			out, err = executeRootCaptureStdout(t, append(args, "--json")...)
			if err != nil {
				t.Fatal(err)
			}
			var list []map[string]any
			if err := json.Unmarshal([]byte(out), &list); err != nil || len(list) != 1 || list[0]["id"] != "p" {
				t.Fatalf("default --json should return an array, got %s", out)
			}
		})
	}
}
