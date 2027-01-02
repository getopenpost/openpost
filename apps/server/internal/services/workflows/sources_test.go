package workflows

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestFeedItemsAndStripHTMLHandleUnclosedFormattingTags(t *testing.T) {
	t.Parallel()
	var nested strings.Builder
	nested.WriteString("<p>")
	for i := range 250 {
		fmt.Fprintf(&nested, "<b a%d>", i)
	}
	for range 400 {
		nested.WriteString("<p>hello ")
	}
	require.Less(t, nested.Len(), 20<<10)

	atomFeed := `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release Log</title>
  <entry>
    <id>urn:entry:1</id>
    <title>Version 2</title>
    <link rel="alternate" href="https://8.8.8.8/posts/2"/>
    <published>2026-10-05T12:00:00Z</published>
    <content type="html"><![CDATA[<script>bad()</script>` + nested.String() + `]]></content>
  </entry>
</feed>`
	require.Less(t, len(atomFeed), 20<<10)

	s, _ := workflowTestService(t, nil)
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": {"application/atom+xml"}},
			Body:       io.NopCloser(strings.NewReader(atomFeed)),
		}, nil
	})}

	items, err := s.feedItems(t.Context(), "https://8.8.8.8/atom.xml")
	require.NoError(t, err)
	require.Len(t, items, 1)
	require.Equal(t, "urn:entry:1", items[0].ID)
	require.Equal(t, "Version 2", items[0].Title)
	require.EqualValues(t, "https://8.8.8.8/posts/2", items[0].URL)
	require.NotContains(t, items[0].Body, "bad()")
	require.Contains(t, items[0].Body, "hello")
	require.NotNil(t, items[0].PublishedAt)
	require.Equal(t, "2026-10-05T12:00:00Z", *items[0].PublishedAt)

	stripped, err := transformText(t.Context(), map[string]any{
		"operation": "strip_html",
		"text":      `<p>Calm <strong>text</strong><script>x()</script></p>` + nested.String(),
	})
	require.NoError(t, err)
	require.Contains(t, stripped["text"], "Calm text")
	require.NotContains(t, stripped["text"], "x()")
}

// The ID decides whether a workflow has already handled an entry.
func TestFeedItemsKeepTheIdentityOfEntries(t *testing.T) {
	t.Parallel()
	s, _ := workflowTestService(t, nil)
	for body, want := range map[string]string{
		`<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://blog.example/"><entry><title>One</title><link href="/1"/></entry></feed>`: "https://blog.example/1",
		`{"items":[{"id":7,"content_text":"One"}]}`: "7",
		// The SHA-256 of the JSON list of title, date and content.
		`<rss><channel><item><title>One</title><pubDate>today</pubDate><description>Text</description></item></channel></rss>`: "660715334300f0214cef89ba90686536883e1be6a1095878fc4d9ef0be145a19",
	} {
		s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
		})}
		items, err := s.feedItems(t.Context(), "https://8.8.8.8/feed")
		require.NoError(t, err)
		require.Len(t, items, 1)
		require.Equal(t, want, items[0].ID)
	}
}

// Entries without an ID or address are known by a hash of what they say. These
// are the hashes that earlier releases stored for them.
func TestKnownFeedEntriesStartNoRunAfterAnUpgrade(t *testing.T) {
	t.Parallel()
	known := map[string]string{
		"7334d9d2a6a987f58fc3906f2012deaafe7ffe8d927a6d5bb744d7301230025a": `<entry><title type="html">&lt;b&gt;Big&lt;/b&gt; &amp;amp; small</title><content type="html">&lt;p&gt;See &lt;a href="/a"&gt;this&lt;/a&gt;&amp;nbsp;now &amp;copy=2;</content></entry>`,
		"66e9262e0d2cffc63f41d019c9f182c1b86cd5a531364e8c7e613cbda993625f": `<entry><title>Markup</title><published>2026-10-05</published><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>One <br/>two &lt; three</p><svg viewBox="0 0 1 1"><path d="M0"/></svg></div></content></entry>`,
		"8a9d2690628c919963b94fdc57dc1bb7946449b973369ca1c64f768a6414d5a3": `<entry><title>Quoted</title><content type="html">Before &amp;amp; <![CDATA[<p>in <svg><style>a{}</style></svg> &amp; <img src="/i">]]></content></entry>`,
		"97c6d528e996675ac2d296aacf7b2388d3a37b562b6ca58ef73f8d8fe1e6a94e": `<entry><title type="text/xhtml">Typed &amp;lt;i&amp;gt;</title><content type="application/xhtml+xml"><p>x</p><p>y</p></content></entry>`,
	}
	feed := `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://blog.example/">`
	s, actor := workflowTestService(t, nil)
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(feed + "</feed>")), Header: make(http.Header)}, nil
	})}
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": reference("source.body")}}})
	workflow.Definition.Source = Source{Kind: "rss", URL: "https://8.8.8.8/feed"}
	workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
	require.NoError(t, err)
	workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
	require.NoError(t, err)
	var record workflowRecord
	require.NoError(t, s.db.NewSelect().Model(&record).Where("id = ?", workflow.ID).Scan(t.Context()))
	for id, entry := range known {
		key, err := sourceEventKey("rss", id)
		require.NoError(t, err)
		_, err = s.db.NewInsert().Model(&eventRecord{WorkflowID: workflow.ID, SourceFingerprint: record.SourceFingerprint, EventKey: key, CreatedAt: time.Now()}).Exec(t.Context())
		require.NoError(t, err)
		feed += entry
	}
	feed += `<entry><id>tag:new</id><title>New</title></entry>`
	require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, `{"workflow_id":"`+workflow.ID+`"}`))
	runs, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
	require.NoError(t, err)
	require.Len(t, runs, 1)
	require.Equal(t, "tag:new", runs[0].Source["id"])
}

// A release workflow was off for eight weeks. Turning it back on started a run
// for each of the 74 releases published in between.
func TestTurningAWorkflowBackOnStartsFromThatMoment(t *testing.T) {
	t.Parallel()
	for name, source := range map[string]Source{
		"feed":     {Kind: "rss", URL: "https://8.8.8.8/feed"},
		"releases": {Kind: "github_release", Repository: "example/releases"},
		"posts":    {Kind: "publication_created"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			s, actor := workflowTestService(t, nil)
			if source.Kind == "github_release" {
				s.urlPolicy.Resolver = githubResolver("140.82.112.5")
			}
			var published []string
			publish := func(title string) {
				published = append(published, title)
				now := time.Now().UTC()
				_, err := s.db.NewInsert().Model(&models.Publication{ID: title, WorkspaceID: "ws", CreatedByID: "user", Title: title, SourceText: title, CreatedAt: now, UpdatedAt: now}).Exec(t.Context())
				require.NoError(t, err)
			}
			s.client = &http.Client{Transport: responseTransport(func(r *http.Request) (*http.Response, error) {
				feed, releases := "<rss><channel>", make([]map[string]any, 0, len(published))
				for i, title := range published {
					feed += "<item><guid>" + title + "</guid><title>" + title + "</title></item>"
					releases = append(releases, map[string]any{"id": i + 1, "name": title, "published_at": time.Now().UTC().Format(time.RFC3339)})
				}
				body := []byte(feed + "</channel></rss>")
				if r.Header.Get("X-GitHub-Api-Version") != "" {
					var err error
					body, err = json.Marshal(releases)
					require.NoError(t, err)
				}
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(bytes.NewReader(body)), Header: make(http.Header)}, nil
			})}
			poll := func(workflow Workflow) []string {
				require.NoError(t, s.HandleJob(t.Context(), jobregistry.TypeWorkflowPoll, fmt.Sprintf(`{"workflow_id":%q}`, workflow.ID)))
				runs, err := s.Runs(t.Context(), actor, "ws", workflow.ID)
				require.NoError(t, err)
				titles := make([]string, 0, len(runs))
				for _, run := range runs {
					titles = append(titles, run.Source["title"].(string))
				}
				return titles
			}
			workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "wait", Kind: KindWait, Inputs: map[string]Value{"minutes": literal(1)}}})
			workflow.Definition.Source = source
			workflow, err := s.Save(t.Context(), actor, "ws", workflow.ID, SaveRequest{Name: workflow.Name, ExpectedRevision: workflow.Revision, Definition: workflow.Definition})
			require.NoError(t, err)
			workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
			require.NoError(t, err)
			publish("While on")
			require.Equal(t, []string{"While on"}, poll(workflow))

			workflow, err = s.Pause(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
			require.NoError(t, err)
			publish("While off")
			workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
			require.NoError(t, err)
			require.Equal(t, []string{"While on"}, poll(workflow))

			publish("On again")
			require.ElementsMatch(t, []string{"While on", "On again"}, poll(workflow))

			// Publishing an edit of a workflow that is on loses nothing in between.
			publish("Before the edit")
			workflow, err = s.Publish(t.Context(), actor, "ws", workflow.ID, workflow.Revision)
			require.NoError(t, err)
			require.ElementsMatch(t, []string{"While on", "On again", "Before the edit"}, poll(workflow))
		})
	}
}

func TestFeedItemsRejectsExcessiveItemCountAndNonFeeds(t *testing.T) {
	t.Parallel()
	var big strings.Builder
	big.WriteString("<rss><channel><title>Big</title>")
	for i := range maxSourceItems + 1 {
		fmt.Fprintf(&big, "<item><guid>%d</guid></item>", i)
	}
	big.WriteString("</channel></rss>")
	require.Less(t, big.Len(), 20<<10)

	s, _ := workflowTestService(t, nil)
	body := big.String()
	s.client = &http.Client{Transport: responseTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})}

	_, err := s.feedItems(t.Context(), "https://8.8.8.8/big.xml")
	require.ErrorContains(t, err, "500 item limit")

	body = "<html><body><p>Not a feed</p></body></html>"
	_, err = s.feedItems(t.Context(), "https://8.8.8.8/page.html")
	require.ErrorContains(t, err, "readable RSS or Atom feed")
}
