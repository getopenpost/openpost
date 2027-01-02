package platform

import (
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

// linkedInFake answers complete request addresses. An address it does not
// know fails the test, so a request LinkedIn would refuse cannot pass here.
func linkedInFake(t *testing.T, answers map[string]linkedInReply) *[]string {
	t.Helper()
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	asked := &[]string{}
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		*asked = append(*asked, req.URL.String())
		require.Equal(t, "Bearer li-token", req.Header.Get("Authorization"))
		require.Equal(t, "2.0.0", req.Header.Get("X-Restli-Protocol-Version"))
		reply, known := answers[req.URL.String()]
		require.True(t, known, "unexpected request %s", req.URL)
		return reply.response(req), nil
	})}
	return asked
}

// linkedInReply is what the fake says to one address.
type linkedInReply struct {
	status int
	body   string
}

func (r linkedInReply) response(req *http.Request) *http.Response {
	return &http.Response{StatusCode: r.status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(r.body)), Request: req}
}

const (
	linkedInMembersAddress = "https://api.linkedin.com/v2/people?ids=List((id:AAA),(id:BBB))&projection=%28results%2A%28id%2ClocalizedFirstName%2ClocalizedLastName%2CvanityName%2CprofilePicture%28displayImage~%3AplayableStreams%29%29%29"
	linkedInPagesAddress   = "https://api.linkedin.com/v2/organizationsLookup?ids=List(1337,1035)&projection=%28results%2A%28id%2ClocalizedName%2CvanityName%2ClogoV2%28original~%3AplayableStreams%29%29%29"

	linkedInMembersAnswer = `{"results":{"(id:AAA)":{"id":"AAA","localizedFirstName":"Katrina","localizedLastName":"Stone","vanityName":"katrina-stone",
		"profilePicture":{"displayImage":"urn:li:digitalmediaAsset:C1","displayImage~":{"elements":[{"artifact":"urn:li:digitalmediaMediaArtifact:(urn:li:digitalmediaAsset:C1,urn:li:digitalmediaMediaArtifactClass:profile-displayphoto-shrink_100_100)",
		"authorizationMethod":"PUBLIC","data":{"com.linkedin.digitalmedia.mediaartifact.StillImage":{"storageSize":{"width":100,"height":100}}},
		"identifiers":[{"identifier":"https://media.licdn.com/dms/image/katrina","index":0,"mediaType":"image/jpeg","identifierType":"EXTERNAL_URL"}]}]}}}},
		"errors":{"(id:BBB)":{"message":"Not enough permissions to access","status":403}},"statuses":{}}`
	linkedInPagesAnswer = `{"results":{"1337":{"id":1337,"localizedName":"Devtestco","vanityName":"devtestco","logoV2":{"original":"urn:li:digitalmediaAsset:D4",
		"original~":{"elements":[{"artifact":"urn:li:digitalmediaMediaArtifact:(urn:li:digitalmediaAsset:D4,urn:li:digitalmediaMediaArtifactClass:company-logo_200_200)","authorizationMethod":"PUBLIC",
		"identifiers":[{"identifier":"https://media.licdn.com/dms/image/devtestco","index":0,"mediaType":"image/png","identifierType":"EXTERNAL_URL"}]}]}}},
		"1035":{"id":1035,"localizedName":"Microsoft","vanityName":"microsoft"}}}`
)

func TestLinkedInReadPeopleNamesMembersAndPagesInOneRequestEach(t *testing.T) {
	asked := linkedInFake(t, map[string]linkedInReply{
		linkedInMembersAddress: {http.StatusOK, linkedInMembersAnswer},
		linkedInPagesAddress:   {http.StatusOK, linkedInPagesAnswer},
	})

	people, err := NewLinkedInAdapter("", "", "", false).ReadPeople(t.Context(), "li-token", []string{
		"urn:li:person:AAA", "urn:li:organization:1337", "urn:li:person:BBB", "urn:li:organization:1035",
		"urn:li:person:x),(id:y", "urn:li:unknown:1",
	})

	require.NoError(t, err)
	require.Len(t, *asked, 2)
	require.Equal(t, map[string]PersonProfile{
		"urn:li:person:AAA":        {Name: "Katrina Stone", Handle: "@katrina-stone", AvatarURL: "https://media.licdn.com/dms/image/katrina"},
		"urn:li:organization:1337": {Name: "Devtestco", Handle: "@devtestco", AvatarURL: "https://media.licdn.com/dms/image/devtestco"},
		"urn:li:organization:1035": {Name: "Microsoft", Handle: "@microsoft"},
	}, people, "a member LinkedIn does not show is missing, not an error")
}

func TestLinkedInReadPeopleKeepsNamesWhenTheOtherPartFails(t *testing.T) {
	linkedInFake(t, map[string]linkedInReply{
		linkedInMembersAddress: {http.StatusForbidden, `{"status":403,"code":"ACCESS_DENIED","message":"Not enough permissions"}`},
		linkedInPagesAddress:   {http.StatusOK, linkedInPagesAnswer},
	})

	people, err := NewLinkedInAdapter("", "", "", false).ReadPeople(t.Context(), "li-token", []string{
		"urn:li:person:AAA", "urn:li:person:BBB", "urn:li:organization:1337", "urn:li:organization:1035",
	})

	require.ErrorContains(t, err, "403")
	require.Len(t, people, 2)
	require.Equal(t, "Devtestco", people["urn:li:organization:1337"].Name)
}

const linkedInPostComments = "https://api.linkedin.com/rest/socialActions/urn%3Ali%3Aactivity%3A900/comments?start="

func linkedInCommentPage(from, to, total int, extra string) string {
	elements := make([]string, 0, to-from)
	for id := from; id < to; id++ {
		elements = append(elements, fmt.Sprintf(`{"id":"%d","commentUrn":"urn:li:comment:(urn:li:activity:900,%d)","actor":"urn:li:person:AAA","message":{"text":"Comment %d"},"created":{"time":1764547200000}%s}`, id, id, id, extra))
	}
	return fmt.Sprintf(`{"paging":{"start":%d,"count":100,"total":%d,"links":[]},"elements":[%s]}`, from, total, strings.Join(elements, ","))
}

func TestLinkedInListCommentsReadsEveryPageOfCommentsAndReplies(t *testing.T) {
	const replies = "https://api.linkedin.com/rest/socialActions/urn%3Ali%3Acomment%3A%28urn%3Ali%3Aactivity%3A900%2C249%29/comments?start="
	linkedInFake(t, map[string]linkedInReply{
		linkedInPostComments + "0&count=100":   {http.StatusOK, linkedInCommentPage(0, 100, 250, "")},
		linkedInPostComments + "100&count=100": {http.StatusOK, linkedInCommentPage(100, 199, 250, "")}, // one was removed
		linkedInPostComments + "200&count=100": {http.StatusOK, linkedInCommentPage(249, 250, 250, `,"commentsSummary":{"totalFirstLevelComments":101}`)},
		replies + "0&count=100":                {http.StatusOK, linkedInCommentPage(1000, 1100, 101, `,"parentComment":"urn:li:comment:(urn:li:activity:900,249)"`)},
		replies + "100&count=100":              {http.StatusOK, linkedInCommentPage(1100, 1101, 101, "")},
	})

	comments, err := NewLinkedInAdapter("", "", "", false).ListComments(t.Context(), "li-token", "urn:li:organization:1", "urn:li:activity:900")

	require.NoError(t, err)
	require.Len(t, comments, 100+99+1+101)
	for index, comment := range comments {
		require.Equal(t, "urn:li:activity:900", comment.ConversationID)
		require.Equal(t, "urn:li:person:AAA", comment.AuthorID)
		if index >= 200 {
			require.Equal(t, "urn:li:comment:(urn:li:activity:900,249)", comment.ParentID)
		}
	}
}

// Half a thread must not be stored as if it were all of it.
func TestLinkedInListCommentsFailsWhenALaterPageFails(t *testing.T) {
	linkedInFake(t, map[string]linkedInReply{
		linkedInPostComments + "0&count=100":   {http.StatusOK, linkedInCommentPage(0, 100, 150, "")},
		linkedInPostComments + "100&count=100": {http.StatusBadRequest, `{"status":400,"message":"no"}`},
	})

	comments, err := NewLinkedInAdapter("", "", "", false).ListComments(t.Context(), "li-token", "urn:li:organization:1", "urn:li:activity:900")

	require.Error(t, err)
	require.NotErrorIs(t, err, ErrCommentThreadTruncated)
	require.Empty(t, comments)
}

func TestLinkedInListCommentsSaysWhenAThreadIsLongerThanItsBound(t *testing.T) {
	answers := map[string]linkedInReply{}
	for page := range 100 {
		answers[linkedInPostComments+strconv.Itoa(page*100)+"&count=100"] = linkedInReply{http.StatusOK, linkedInCommentPage(page*100, page*100+1, 1_000_000, "")}
	}
	asked := linkedInFake(t, answers)

	comments, err := NewLinkedInAdapter("", "", "", false).ListComments(t.Context(), "li-token", "urn:li:organization:1", "urn:li:activity:900")

	require.ErrorIs(t, err, ErrCommentThreadTruncated)
	require.Len(t, comments, 100)
	require.Len(t, *asked, 100)
}
