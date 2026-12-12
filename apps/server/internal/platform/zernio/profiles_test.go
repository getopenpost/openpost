package zernio

import (
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

const scopedKey = `{"apiKeyId":"key1","key":{"id":"key1","permission":"read-write","scope":"profiles","profileIds":["p1","p2"]},
"user":{"id":"user1"},"workspace":null,"access":{"readOnly":false,"disabledResourceGroups":[],"readOnlyResourceGroups":[]}}`

func TestProfiles(t *testing.T) {
	c := mock(t,
		exchange{request: "GET /v2/auth/verify", status: 200, body: scopedKey},
		exchange{request: "GET /v2/profiles?limit=100", status: 200, body: `{"data":[{"id":"p1","name":"One","externalId":null}],"pagination":{"hasMore":true,"nextCursor":"p+/="}}`},
		exchange{request: "GET /v2/profiles?cursor=p%2B%2F%3D&limit=100", status: 200, body: `{"data":[{"id":"p2","name":"Two","externalId":"openpost-w"}],"pagination":{"hasMore":false,"nextCursor":null}}`})
	id, profiles, err := c.Profiles(t.Context(), "secret")
	require.NoError(t, err)
	require.Equal(t, Identity{UserID: "user1"}, id)
	require.Equal(t, []Profile{{ID: "p1", Name: "One"}, {ID: "p2", Name: "Two", ExternalID: "openpost-w"}}, profiles)
	data, err := json.Marshal(profiles)
	require.NoError(t, err)
	require.JSONEq(t, `[{"id":"p1","name":"One"},{"id":"p2","name":"Two"}]`, string(data))
}

func TestProfilesRejectUnusablePage(t *testing.T) {
	for _, body := range []string{
		`{"data":[{"id":"outside","name":"Other"}],"pagination":{"hasMore":false}}`,
		`{"data":[{"id":"p1","name":"my sec\u0072et"}],"pagination":{"hasMore":false}}`,
		`{"data":[],"pagination":{"hasMore":true,"nextCursor":"secret"}}`,
		`{"data":[],"pagination":{"hasMore":true,"nextCursor":null}}`,
	} {
		c := mock(t, exchange{request: "GET /v2/auth/verify", status: 200, body: scopedKey}, exchange{request: "GET /v2/profiles?limit=100", status: 200, body: body})
		id, profiles, err := c.Profiles(t.Context(), "secret")
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, id)
		require.Nil(t, profiles)
	}
}

func TestCreateProfileRetry(t *testing.T) {
	var attemptKeys []string
	check := func(r *http.Request) {
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"name":"Team","externalId":"openpost-w"}`, string(body))
		attemptKeys = append(attemptKeys, r.Header.Get("Idempotency-Key"))
	}
	c := mock(t, exchange{request: "POST /v2/profiles", check: check},
		exchange{request: "POST /v2/profiles", check: check, status: 201, body: `{"id":"p1","name":"Team","externalId":"openpost-w"}`})
	_, err := c.CreateProfile(t.Context(), "secret", "Team", "openpost-w")
	require.ErrorIs(t, err, errRequest)
	profile, err := c.CreateProfile(t.Context(), "secret", "Team", "openpost-w")
	require.NoError(t, err)
	require.Equal(t, Profile{ID: "p1", Name: "Team", ExternalID: "openpost-w"}, profile)
	require.NotEmpty(t, attemptKeys[0])
	require.Equal(t, attemptKeys[0], attemptKeys[1])
	require.NotContains(t, attemptKeys[0], "secret")
}

func TestCreateProfileRejectsMismatchAndDeniedScope(t *testing.T) {
	for _, tt := range []struct {
		status int
		body   string
		want   error
	}{
		{201, `{"id":"p1","name":"Team","externalId":"other"}`, errResponse},
		{201, `{"id":"secret","name":"Team","externalId":"openpost-w"}`, errResponse},
		{403, `{"error":{"message":"secret"}}`, ErrForbidden},
	} {
		c := mock(t, exchange{request: "POST /v2/profiles", status: tt.status, body: tt.body})
		profile, err := c.CreateProfile(t.Context(), "secret", "Team", "openpost-w")
		require.ErrorIs(t, err, tt.want)
		require.NotContains(t, err.Error(), "secret")
		require.Empty(t, profile)
	}
}
