package platform

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// linkedInVersionGate is a fake api.linkedin.com that serves only some
// versions. It refuses others the way LinkedIn does, before any endpoint runs.
type linkedInVersionGate struct {
	mu     sync.Mutex
	active map[string]bool
	// answer replaces the response of a served version.
	answer   func(*http.Request) (*http.Response, error)
	versions []string
	bodies   []string
	now      time.Time
}

func newLinkedInVersionGate(t *testing.T, now time.Time, active ...string) *linkedInVersionGate {
	t.Helper()
	t.Setenv("LINKEDIN_API_VERSION", "")
	gate := &linkedInVersionGate{now: now}
	gate.serve(active...)
	oldClient, oldVersions := httpClient, linkedInVersions
	t.Cleanup(func() { httpClient, linkedInVersions = oldClient, oldVersions })
	httpClient = &http.Client{Transport: roundTripFunc(gate.roundTrip)}
	linkedInVersions = &linkedInVersionResolver{now: func() time.Time { return gate.now }}
	return gate
}

func (g *linkedInVersionGate) serve(active ...string) {
	g.active = map[string]bool{}
	for _, version := range active {
		g.active[version] = true
	}
}

func (g *linkedInVersionGate) roundTrip(r *http.Request) (*http.Response, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if r.URL.Host != "api.linkedin.com" || !strings.HasPrefix(r.URL.Path, "/rest/") {
		response := jsonResponse(r, `{}`)
		response.Header.Set("ETag", `"part"`)
		return response, nil
	}
	body := ""
	if r.Body != nil {
		data, err := io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
		body = string(data)
	}
	version := r.Header.Get("Linkedin-Version")
	g.versions, g.bodies = append(g.versions, version), append(g.bodies, body)
	if !g.active[version] {
		return jsonResponseWithStatus(r, http.StatusUpgradeRequired, `{"status":426,"code":"NONEXISTENT_VERSION","message":"Requested version `+version+` is not active"}`), nil
	}
	if g.answer != nil {
		return g.answer(r)
	}
	return jsonResponse(r, `{}`), nil
}

// requested returns the versions asked for since the last call.
func (g *linkedInVersionGate) requested() []string {
	versions := g.versions
	g.versions, g.bodies = nil, nil
	return versions
}

func getLinkedIn(t *testing.T) error {
	_, err := linkedInGet(t.Context(), "https://api.linkedin.com/rest/posts", "token")
	return err
}

var newYear2027 = time.Date(2027, time.January, 1, 0, 30, 0, 0, time.UTC)

func TestLinkedInVersionStartsAtThePreviousCalendarMonth(t *testing.T) {
	for _, tc := range []struct{ now, want string }{
		{"2027-01-01T00:00:00Z", "202612"},
		{"2027-01-31T12:00:00Z", "202612"},
		{"2027-03-31T12:00:00Z", "202702"},
		{"2028-03-30T12:00:00Z", "202802"},
		{"2027-05-31T23:59:59Z", "202704"},
		{"2027-07-31T12:00:00Z", "202706"},
		{"2027-10-31T12:00:00Z", "202709"},
		{"2027-12-31T12:00:00Z", "202711"},
		// Still February in UTC.
		{"2027-03-01T01:00:00+02:00", "202701"},
	} {
		t.Run(tc.now, func(t *testing.T) {
			now, err := time.Parse(time.RFC3339, tc.now)
			require.NoError(t, err)
			gate := newLinkedInVersionGate(t, now, tc.want)
			require.NoError(t, getLinkedIn(t))
			require.Equal(t, []string{tc.want}, gate.requested())
		})
	}
}

func TestLinkedInVersionStepsBackAndRemembers(t *testing.T) {
	for _, tc := range []struct {
		name, active string
		want         []string
	}{
		{"one month", "202611", []string{"202612", "202611"}},
		{"several months", "202609", []string{"202612", "202611", "202610", "202609"}},
		{"oldest allowed", "202606", []string{"202612", "202611", "202610", "202609", "202608", "202607", "202606"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gate := newLinkedInVersionGate(t, newYear2027, tc.active)
			require.NoError(t, getLinkedIn(t))
			require.Equal(t, tc.want, gate.requested())
			require.NoError(t, getLinkedIn(t))
			require.Equal(t, []string{tc.active}, gate.requested(), "the found version is used at once")
		})
	}
}

func TestLinkedInVersionSearchIsBounded(t *testing.T) {
	gate := newLinkedInVersionGate(t, newYear2027, "202605")
	err := getLinkedIn(t)
	var answer *HTTPError
	require.ErrorAs(t, err, &answer)
	require.Equal(t, http.StatusUpgradeRequired, answer.StatusCode)
	require.Len(t, gate.requested(), 7)
}

func TestLinkedInVersionLooksForNewerOnesDaily(t *testing.T) {
	gate := newLinkedInVersionGate(t, newYear2027, "202611")
	require.NoError(t, getLinkedIn(t))
	gate.requested()

	gate.serve("202611", "202612")
	gate.now = newYear2027.Add(23 * time.Hour)
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202611"}, gate.requested())

	// Using the remembered version does not extend it.
	gate.now = newYear2027.Add(24 * time.Hour)
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202612"}, gate.requested())
}

func TestLinkedInVersionRecoversWhenTheRememberedOneIsRetired(t *testing.T) {
	gate := newLinkedInVersionGate(t, newYear2027, "202611")
	require.NoError(t, getLinkedIn(t))
	gate.requested()

	gate.serve("202612")
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202611", "202612"}, gate.requested())
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202612"}, gate.requested())
}

func TestLinkedInConfiguredVersionIsNeverReplaced(t *testing.T) {
	gate := newLinkedInVersionGate(t, newYear2027, "202611", "202612")
	require.NoError(t, getLinkedIn(t))
	gate.requested()

	t.Setenv("LINKEDIN_API_VERSION", "202501")
	err := getLinkedIn(t)
	require.ErrorContains(t, err, "NONEXISTENT_VERSION")
	require.Equal(t, []string{"202501"}, gate.requested())

	t.Setenv("LINKEDIN_API_VERSION", "202611")
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202611"}, gate.requested())
}

func TestLinkedInOtherErrorsKeepTheVersion(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"401", 401, `{"status":401,"code":"EXPIRED_ACCESS_TOKEN"}`},
		{"403", 403, `{"status":403,"code":"ACCESS_DENIED"}`},
		{"500", 500, `{"status":500,"code":"INTERNAL_SERVER_ERROR"}`},
		{"500 naming the version code", 500, `{"status":500,"code":"NONEXISTENT_VERSION"}`},
		{"426 for another reason", 426, `{"status":426,"code":"UPGRADE_REQUIRED"}`},
		{"426 without a code", 426, ``},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gate := newLinkedInVersionGate(t, newYear2027, "202612")
			gate.answer = func(r *http.Request) (*http.Response, error) {
				return jsonResponseWithStatus(r, tc.status, tc.body), nil
			}
			var answer *HTTPError
			require.ErrorAs(t, getLinkedIn(t), &answer)
			require.Equal(t, tc.status, answer.StatusCode)
			require.Equal(t, []string{"202612"}, gate.requested())
		})
	}
}

func TestLinkedInPostIsResentOnlyForARefusedVersion(t *testing.T) {
	publish := func(ctx context.Context) (PublishResult, error) {
		return NewLinkedInAdapter("", "", "", false).Publish(ctx, "token", "member-1", &PublishRequest{Content: "Launch update"})
	}

	t.Run("accepted after stepping back", func(t *testing.T) {
		gate := newLinkedInVersionGate(t, newYear2027, "202611")
		gate.answer = func(r *http.Request) (*http.Response, error) {
			response := jsonResponseWithStatus(r, http.StatusCreated, "")
			response.Header.Set("X-Restli-Id", "urn:li:share:7000000000000000001")
			return response, nil
		}
		result, err := publish(t.Context())
		require.NoError(t, err)
		require.Equal(t, "urn:li:share:7000000000000000001", result.ExternalID)
		require.Equal(t, []string{"202612", "202611"}, gate.versions)
		require.Contains(t, gate.bodies[0], "Launch update")
		require.Equal(t, gate.bodies[0], gate.bodies[1])
	})

	for name, answer := range map[string]func(*http.Request) (*http.Response, error){
		"server error": func(r *http.Request) (*http.Response, error) {
			return jsonResponseWithStatus(r, http.StatusInternalServerError, `{}`), nil
		},
		"lost answer": func(*http.Request) (*http.Response, error) { return nil, io.ErrUnexpectedEOF },
	} {
		t.Run(name+" after stepping back is not retried", func(t *testing.T) {
			gate := newLinkedInVersionGate(t, newYear2027, "202611", "202610")
			gate.answer = answer
			_, err := publish(t.Context())
			require.Error(t, err)
			require.Equal(t, []string{"202612", "202611"}, gate.requested())
		})
	}

	t.Run("no active version returns the 426 refusal", func(t *testing.T) {
		gate := newLinkedInVersionGate(t, newYear2027)
		_, err := publish(t.Context())
		var answer *HTTPError
		require.ErrorAs(t, err, &answer)
		require.Equal(t, http.StatusUpgradeRequired, answer.StatusCode)
		require.Equal(t, "NONEXISTENT_VERSION", answer.Code)
		require.Len(t, gate.requested(), 7)
	})

	t.Run("canceled after the refusal sends nothing more", func(t *testing.T) {
		gate := newLinkedInVersionGate(t, newYear2027, "202611")
		ctx, cancel := context.WithCancel(t.Context())
		served := httpClient.Transport
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			defer cancel()
			return served.RoundTrip(r)
		})}
		_, err := publish(ctx)
		var answer *HTTPError
		require.ErrorAs(t, err, &answer)
		require.Equal(t, http.StatusUpgradeRequired, answer.StatusCode)
		require.Equal(t, []string{"202612"}, gate.requested())
	})
}

func TestEveryLinkedInOperationFindsTheActiveVersion(t *testing.T) {
	const (
		person       = "member-1"
		organization = "urn:li:organization:42"
		post         = "urn:li:share:7000000000000000001"
		comment      = "urn:li:comment:(urn:li:activity:7000000000000000002,7000000000000000003)"
	)
	adapter := NewLinkedInAdapter("", "", "", false, true)
	adapter.enableMemberReads, adapter.enableMemberAnalytics = true, true
	community := NewLinkedInAdapter("", "", "", false, true)
	community.authMode = "community_management"
	upload := func(mime string) func(context.Context) error {
		return func(ctx context.Context) error {
			_, err := adapter.UploadMedia(ctx, "token", person, mime, strings.NewReader("data"))
			return err
		}
	}
	period := AccountAnalyticsRequest{
		AccountID: person, GrantedScopes: []string{linkedinScopeMemberPostAnalytics, linkedinScopeMemberProfileAnalytics},
		ReportingPeriodStart: newYear2027.AddDate(0, 0, -3), ReportingPeriodEnd: newYear2027,
	}

	for name, operation := range map[string]func(context.Context) error{
		"publish": func(ctx context.Context) error {
			_, err := adapter.Publish(ctx, "token", person, &PublishRequest{Content: "text"})
			return err
		},
		"publish reply": func(ctx context.Context) error {
			_, err := adapter.Publish(ctx, "token", person, &PublishRequest{Content: "text", ReplyToID: post})
			return err
		},
		"repost": func(ctx context.Context) error {
			_, err := adapter.Repost(ctx, "token", person, RepostRequest{ExternalID: post})
			return err
		},
		"unrepost": func(ctx context.Context) error {
			return adapter.Unrepost(ctx, "token", person, UnrepostRequest{RepostExternalID: post})
		},
		"image upload":    upload("image/png"),
		"video upload":    upload("video/mp4"),
		"document upload": upload("application/pdf"),
		"media status": func(ctx context.Context) error {
			return linkedInMediaStatus(ctx, "token", "video", "urn:li:video:asset")
		},
		"list comments": func(ctx context.Context) error {
			_, err := adapter.ListComments(ctx, "token", person, post)
			return err
		},
		"reply to comment": func(ctx context.Context) error {
			_, err := adapter.ReplyToComment(ctx, "token", person, comment, "thanks")
			return err
		},
		"delete comment": func(ctx context.Context) error { return adapter.DeleteComment(ctx, "token", person, comment) },
		"member followers": func(ctx context.Context) error {
			_, err := adapter.FetchAccountAnalytics(ctx, "token", period)
			return err
		},
		"page followers": func(ctx context.Context) error {
			_, err := adapter.FetchAccountAnalytics(ctx, "token", AccountAnalyticsRequest{AccountID: organization})
			return err
		},
		"daily analytics": func(ctx context.Context) error {
			_, err := adapter.FetchAccountDailyAnalytics(ctx, "token", period)
			return err
		},
		"member post analytics": func(ctx context.Context) error {
			_, err := adapter.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{AccountID: person, ExternalIDs: []string{post}})
			return err
		},
		"page post analytics": func(ctx context.Context) error {
			_, err := adapter.FetchContentAnalytics(ctx, "token", ContentAnalyticsRequest{AccountID: organization, ExternalIDs: []string{post}})
			return err
		},
		"post import": func(ctx context.Context) error {
			_, err := adapter.ListNativePosts(ctx, "token", NativePostRequest{AccountID: person})
			return err
		},
		"mention lookup": func(ctx context.Context) error {
			_, err := adapter.LookupMentions(ctx, "token", "openpost")
			return err
		},
		"administered pages": func(ctx context.Context) error {
			_, err := adapter.administeredOrganizations(ctx, "token")
			return err
		},
		"page lookup": func(ctx context.Context) error {
			_, err := adapter.fetchOrganizations(ctx, "token", []string{"42"})
			return err
		},
		"page lookup, community management": func(ctx context.Context) error {
			_, err := community.fetchOrganizations(ctx, "token", []string{"42"})
			return err
		},
		"page logo": func(ctx context.Context) error {
			linkedInLogoDownloadURL(ctx, "token", "urn:li:image:logo")
			return nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			gate := newLinkedInVersionGate(t, newYear2027, "202611")
			// The bare {} answer is enough to see which versions are asked for.
			// Some operations then fail to read it, which is not the point here.
			if err := operation(t.Context()); err != nil {
				require.NotContains(t, err.Error(), "NONEXISTENT_VERSION")
			}
			versions := gate.requested()
			require.GreaterOrEqual(t, len(versions), 2)
			require.Equal(t, "202612", versions[0])
			for _, version := range versions[1:] {
				require.Equal(t, "202611", version)
			}
		})
	}
}

func TestLinkedInVersionIsSharedSafely(t *testing.T) {
	gate := newLinkedInVersionGate(t, newYear2027, "202611")
	var group sync.WaitGroup
	errs := make([]error, 20)
	for index := range errs {
		group.Go(func() { errs[index] = getLinkedIn(t) })
	}
	group.Wait()
	for _, err := range errs {
		require.NoError(t, err)
	}
	gate.requested()
	require.NoError(t, getLinkedIn(t))
	require.Equal(t, []string{"202611"}, gate.requested())
}
