package ai

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/netguard"
	"github.com/stretchr/testify/require"
)

func studioRouterServer(t *testing.T, handle http.HandlerFunc) *StudioRouter {
	t.Helper()
	server := httptest.NewServer(handle)
	t.Cleanup(server.Close)
	return NewStudioRouter(server.URL)
}

func TestStudioRouterModelsKeepUnknownModelsAndSettings(t *testing.T) {
	client := studioRouterServer(t, func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/models", r.URL.Path)
		require.Empty(t, r.Header.Get("Authorization"), "the model list is public")
		_, _ = io.WriteString(w, `{"data":[
			{"id":"sample-video","name":"Sample Video","type":"video","unknown":{"a":1},"modes":[
				{"mode":"animate","label":"Animate a picture","inputs":[{"name":"picture","type":"image","list":false,"required":true}],
				 "options":[{"name":"length","type":"integer","min":2,"max":9,"default":4,"extra":true},{"name":"shape","type":"string","values":["wide","tall"]}]}]},
			{"id":"empty","name":"Without modes","type":"video","modes":[]}]}`)
	})
	models, err := client.MediaModels(t.Context())
	require.NoError(t, err)
	require.Len(t, models, 1)
	mode := models[0].Modes[0]
	require.Equal(t, "animate", mode.ID)
	require.Equal(t, "picture", mode.Inputs[0].Name)
	require.InDelta(t, 9, *mode.Options[0].Max, 0)
	require.EqualValues(t, 4, mode.Options[0].Default)
	require.Equal(t, []any{"wide", "tall"}, mode.Options[1].Values)
}

func TestStudioRouterSubmitsOnceForOneRequestID(t *testing.T) {
	client := studioRouterServer(t, func(w http.ResponseWriter, r *http.Request) {
		require.Equal(t, "/v1/generations", r.URL.Path)
		require.Equal(t, "Bearer workspace-key", r.Header.Get("Authorization"))
		require.Equal(t, "run-1", r.Header.Get("Idempotency-Key"))
		var body map[string]any
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, map[string]any{"model": "sample-video", "mode": "animate", "prompt": "Wind", "inputs": map[string]any{"picture": "https://files.test/1"}, "options": map[string]any{"length": 4.0}}, body)
		w.WriteHeader(http.StatusAccepted)
		_, _ = io.WriteString(w, `{"id":"job_1","status":"queued","output":[],"error":null,"cost_usd":null}`)
	})
	job, err := client.SubmitMedia(t.Context(), "workspace-key", "run-1", MediaRequest{Model: "sample-video", Mode: "animate", Prompt: "Wind", Inputs: map[string]any{"picture": "https://files.test/1"}, Options: map[string]any{"length": 4}})
	require.NoError(t, err)
	require.Equal(t, MediaJob{ID: "job_1", State: MediaJobRunning}, job)
}

func TestStudioRouterJobStates(t *testing.T) {
	answers := map[string]string{
		"done":   `{"id":"done","status":"succeeded","output":[{"url":"https://files.test/a.mp4","content_type":"video/mp4"}],"cost_usd":0.1234564}`,
		"failed": `{"id":"failed","status":"failed","output":[],"error":{"code":"x","message":"The picture is too small."}}`,
		"other":  `{"id":"other","status":"something_new","output":[]}`,
	}
	client := studioRouterServer(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, answers[strings.TrimPrefix(r.URL.Path, "/v1/jobs/")])
	})
	done, err := client.MediaJob(t.Context(), "key", "done")
	require.NoError(t, err)
	require.Equal(t, MediaJobSucceeded, done.State)
	require.Equal(t, []MediaOutput{{URL: "https://files.test/a.mp4", ContentType: "video/mp4"}}, done.Outputs)
	require.EqualValues(t, 123456, *done.CostMicrousd)
	failed, err := client.MediaJob(t.Context(), "key", "failed")
	require.NoError(t, err)
	require.Equal(t, MediaJobFailed, failed.State)
	require.Equal(t, "The picture is too small.", failed.Message)
	other, err := client.MediaJob(t.Context(), "key", "other")
	require.NoError(t, err)
	require.Equal(t, MediaJobFailed, other.State)
}

func TestStudioRouterSeparatesRefusalsFromMissingAnswers(t *testing.T) {
	status, body := 0, ""
	client := studioRouterServer(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	})
	estimate := func(code int, answer string) error {
		status, body = code, answer
		_, err := client.EstimateMedia(t.Context(), "key", MediaRequest{Model: "sample-video"})
		return err
	}
	var refused *MediaRefused
	require.ErrorAs(t, estimate(http.StatusBadRequest, `{"error":{"code":"x","message":"length must be at most 9."}}`), &refused)
	require.Equal(t, "length must be at most 9.", refused.Message)
	require.ErrorAs(t, estimate(http.StatusNotFound, "<html>"), &refused)
	require.Equal(t, "Studio Router answered with HTTP 404.", refused.Message)
	require.ErrorIs(t, estimate(http.StatusUnauthorized, `{}`), ErrMediaKey)
	require.ErrorIs(t, estimate(http.StatusTooManyRequests, `{}`), ErrMediaUnavailable)
	require.ErrorIs(t, estimate(http.StatusBadGateway, ``), ErrMediaUnavailable)
	require.ErrorIs(t, estimate(http.StatusOK, `not json`), ErrMediaUnavailable)
	require.ErrorIs(t, estimate(http.StatusOK, `{}`), ErrMediaUnavailable, "a missing price is not a free one")
}

func TestStudioRouterKeepsTheKeyToItsOwnHost(t *testing.T) {
	leaked := ""
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		leaked += r.Header.Get("Authorization")
		_, _ = io.WriteString(w, "video")
	}))
	t.Cleanup(elsewhere.Close)
	client := studioRouterServer(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL, http.StatusTemporaryRedirect)
	})
	require.Error(t, client.CheckMediaKey(t.Context(), "workspace-key"))

	_, err := client.DownloadMedia(t.Context(), MediaOutput{URL: elsewhere.URL}, 1024)
	require.ErrorIs(t, err, ErrMediaUnavailable, "a result link cannot reach a private address")

	netguard.AllowPrivateNetworks([]netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")})
	t.Cleanup(func() { netguard.AllowPrivateNetworks(nil) })
	body, err := client.DownloadMedia(t.Context(), MediaOutput{URL: elsewhere.URL}, 1024)
	require.NoError(t, err)
	defer body.Close()
	content, err := io.ReadAll(body)
	require.NoError(t, err)
	require.Equal(t, "video", string(content))
	_, err = client.DownloadMedia(t.Context(), MediaOutput{URL: elsewhere.URL}, 2)
	require.ErrorIs(t, err, ErrMediaUnavailable)
	require.Empty(t, leaked)
}
