package providerinbox

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

var (
	testZernioWebhookSecret       = "whsec_" + base64.StdEncoding.EncodeToString([]byte("test-zernio-webhook-secret"))
	testZernioInstanceFingerprint = "fp-instance"
)

func testZernioConfig() ZernioConfig {
	return ZernioConfig{
		WebhookSecret:          testZernioWebhookSecret,
		InstanceKeyFingerprint: testZernioInstanceFingerprint,
	}
}

func captureZernioLogs(t *testing.T, fn func()) string {
	t.Helper()
	var buf bytes.Buffer
	origOut := log.Writer()
	origFlags := log.Flags()
	log.SetOutput(&buf)
	log.SetFlags(0)
	defer func() {
		log.SetOutput(origOut)
		log.SetFlags(origFlags)
	}()
	fn()
	return buf.String()
}

func signZernioWebhook(secret, webhookID string, ts int64, body []byte) string {
	key := []byte(secret)
	if encoded, ok := strings.CutPrefix(secret, "whsec_"); ok && encoded != "" {
		if decoded, err := base64.StdEncoding.DecodeString(encoded); err == nil && len(decoded) > 0 {
			key = decoded
		}
	}
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(webhookID))
	mac.Write([]byte{'.'})
	mac.Write([]byte(strconv.FormatInt(ts, 10)))
	mac.Write([]byte{'.'})
	mac.Write(body)
	return "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
}

func signedZernioRequest(secret, webhookID string, ts int64, body []byte) *http.Request {
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://openpost.test/api/v1/webhooks/zernio", bytes.NewReader(body))
	req.Header.Set("webhook-id", webhookID)
	req.Header.Set("webhook-timestamp", strconv.FormatInt(ts, 10))
	req.Header.Set("webhook-signature", signZernioWebhook(secret, webhookID, ts, body))
	return req
}

type zernioFixture struct {
	service    *Service
	now        time.Time
	scheduled  int
	hostedConn string
	hostedAcc  string
	byokConn   string
	byokAcc    string
}

func newZernioFixture(t *testing.T) *zernioFixture {
	t.Helper()
	db := testdb.New(t)
	ctx := t.Context()

	now := time.Date(2026, 12, 26, 18, 0, 0, 0, time.UTC)

	_, err := db.NewInsert().Model(&models.Workspace{ID: "ws-hosted", Name: "Hosted Workspace"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-byok", Name: "BYOK Workspace"}).Exec(ctx)
	require.NoError(t, err)

	// Instance-managed Hosted Zernio connection.
	_, err = db.ExecContext(ctx, `
		INSERT INTO publishing_connections (
			id, workspace_id, backend, instance_managed, backend_user_id, backend_workspace_id,
			profile_id, server_key_fingerprint
		) VALUES (
			'instance:ws-hosted', 'ws-hosted', 'zernio', TRUE, 'zu-hosted', 'zw-hosted',
			'prof-hosted', 'fp-instance'
		)
	`)
	require.NoError(t, err)

	// BYOK workspace Zernio connection.
	_, err = db.ExecContext(ctx, `
		INSERT INTO publishing_connections (
			id, workspace_id, backend, instance_managed, backend_user_id, backend_workspace_id,
			profile_id, credential_encrypted
		) VALUES (
			'byok-conn-1', 'ws-byok', 'zernio', FALSE, 'zu-byok', 'zw-byok',
			'prof-byok', ?
		)
	`, []byte("encrypted-byok-key"))
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:                     "acc-hosted-x",
		WorkspaceID:            "ws-hosted",
		Slug:                   "hosted-x",
		Platform:               "x",
		AccountID:              "x-remote-1",
		PublishingBackend:      models.PublishingBackendZernio,
		PublishingConnectionID: "instance:ws-hosted",
		BackendAccountID:       "z_acc_hosted_1",
		BackendProfileID:       "prof-hosted",
		AccessTokenEnc:         []byte{},
		CapabilityCheckedAt:    now.Add(-time.Hour),
		IsActive:               true,
	}).Exec(ctx)
	require.NoError(t, err)

	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID:                     "acc-byok-x",
		WorkspaceID:            "ws-byok",
		Slug:                   "byok-x",
		Platform:               "x",
		AccountID:              "x-remote-byok",
		PublishingBackend:      models.PublishingBackendZernio,
		PublishingConnectionID: "byok-conn-1",
		BackendAccountID:       "z_acc_byok_1",
		BackendProfileID:       "prof-byok",
		AccessTokenEnc:         []byte{},
		CapabilityCheckedAt:    now.Add(-time.Hour),
		IsActive:               true,
	}).Exec(ctx)
	require.NoError(t, err)

	fx := &zernioFixture{
		now:        now,
		hostedConn: "instance:ws-hosted",
		hostedAcc:  "acc-hosted-x",
		byokConn:   "byok-conn-1",
		byokAcc:    "acc-byok-x",
	}
	svc := NewService(db, servicecrypto.NewTokenEncryptor("test-key"))
	svc.now = func() time.Time { return fx.now }
	svc.SetReceiptScheduler(func(context.Context) error {
		fx.scheduled++
		return nil
	})
	fx.service = svc
	return fx
}

func zernioCommentPayload(eventID, zernioAccountID string) []byte {
	return []byte(`{
		"id": "` + eventID + `",
		"type": "comment.received",
		"apiVersion": 2,
		"data": {
			"object": {
				"id": "` + zernioAccountID + `:post_100:cmt_1",
				"platform": "twitter",
				"platformPostId": "post_100",
				"message": "Love this launch!",
				"createdTime": "2026-12-26T17:59:00Z",
				"from": {"id": "u_1", "name": "Ada", "username": "ada"}
			}
		}
	}`)
}

func TestZernioHandlerRejectsBadMethodUnconfiguredOversizeAndInvalidSignatures(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())

	t.Run("non-POST rejected with 405 and Allow header", func(t *testing.T) {
		rec := httptest.NewRecorder()
		req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://openpost.test/api/v1/webhooks/zernio", nil)
		handler.ServeHTTP(rec, req)
		require.Equal(t, http.StatusMethodNotAllowed, rec.Code)
		require.Equal(t, http.MethodPost, rec.Header().Get("Allow"))
	})

	t.Run("empty secret returns 503", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_unconf", "z_acc_hosted_1")
		fx.service.ZernioHandler(ZernioConfig{
			WebhookSecret:          "   ",
			InstanceKeyFingerprint: testZernioInstanceFingerprint,
		}).ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_unconf", fx.now.Unix(), body))
		require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	})

	t.Run("empty instance key fingerprint returns 503", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_nofp", "z_acc_hosted_1")
		fx.service.ZernioHandler(ZernioConfig{
			WebhookSecret:          testZernioWebhookSecret,
			InstanceKeyFingerprint: "   ",
		}).ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_nofp", fx.now.Unix(), body))
		require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	})

	t.Run("nil encryptor returns 503", func(t *testing.T) {
		unconfigured := NewService(fx.service.db, nil)
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_noenc", "z_acc_hosted_1")
		unconfigured.ZernioHandler(testZernioConfig()).ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_noenc", fx.now.Unix(), body))
		require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	})

	t.Run("oversize body returns 413", func(t *testing.T) {
		rec := httptest.NewRecorder()
		oversize := bytes.Repeat([]byte("a"), MaxBodyBytes+1)
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://openpost.test/api/v1/webhooks/zernio", bytes.NewReader(oversize))
		handler.ServeHTTP(rec, req)
		require.Equal(t, http.StatusRequestEntityTooLarge, rec.Code)
	})

	t.Run("wrong secret returns 403", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_badsig", "z_acc_hosted_1")
		handler.ServeHTTP(rec, signedZernioRequest("whsec_d3Jvbmctc2VjcmV0", "evt_badsig", fx.now.Unix(), body))
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("expired timestamp returns 403", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_old", "z_acc_hosted_1")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_old", fx.now.Unix()-301, body))
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("future timestamp beyond replay window returns 403", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_future", "z_acc_hosted_1")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_future", fx.now.Unix()+301, body))
		require.Equal(t, http.StatusForbidden, rec.Code)
	})

	t.Run("malformed JSON returns 400", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := []byte(`not-json`)
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_badjson", fx.now.Unix(), body))
		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	t.Run("overlong event id returns 400", func(t *testing.T) {
		rec := httptest.NewRecorder()
		longID := "evt_" + strings.Repeat("x", 252)
		require.Len(t, longID, 256)
		body := zernioCommentPayload(longID, "z_acc_hosted_1")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "msg_overlong", fx.now.Unix(), body))
		require.Equal(t, http.StatusBadRequest, rec.Code)
	})

	count, err := fx.service.db.NewSelect().Model((*models.ZernioWebhookReceipt)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
	require.Zero(t, fx.scheduled)
}

func TestZernioHandlerAcceptsDistinctWebhookIDAndDedupesOnEventID(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())
	body := zernioCommentPayload("evt_canonical_1", "z_acc_hosted_1")

	firstDeliveryID := "msg_delivery_1"
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, signedZernioRequest(testZernioWebhookSecret, firstDeliveryID, fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec1.Code)

	// Retry delivery with a new webhook-id header but the same JSON event ID dedupes cleanly.
	secondDeliveryID := "msg_delivery_2"
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, signedZernioRequest(testZernioWebhookSecret, secondDeliveryID, fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec2.Code)

	var rows []models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&rows).Scan(t.Context()))
	require.Len(t, rows, 1)
	require.Equal(t, "evt_canonical_1", rows[0].EventID)
}

func TestZernioHandlerIgnoresNonCommentTestLiveAndDarkPostEvents(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())

	cases := []struct {
		name    string
		eventID string
		body    string
	}{
		{
			name:    "webhook.test",
			eventID: "evt_test_ping",
			body:    `{"id":"evt_test_ping","type":"webhook.test","apiVersion":2}`,
		},
		{
			name:    "post.published",
			eventID: "evt_post_pub",
			body:    `{"id":"evt_post_pub","type":"post.published","apiVersion":2,"data":{"object":{"id":"p1"}}}`,
		},
		{
			name:    "comment with test true",
			eventID: "evt_comment_test",
			body: `{
				"id": "evt_comment_test",
				"type": "comment.received",
				"apiVersion": 2,
				"test": true,
				"data": {"object": {"id": "z_acc_hosted_1:post_1:cmt_1", "platform": "twitter", "message": "hi"}}
			}`,
		},
		{
			name:    "comment with isLive true",
			eventID: "evt_comment_live",
			body: `{
				"id": "evt_comment_live",
				"type": "comment.received",
				"apiVersion": 2,
				"data": {"object": {"id": "z_acc_hosted_1:post_1:cmt_2", "platform": "twitter", "message": "live", "isLive": true}}
			}`,
		},
		{
			name:    "comment with ad.isDarkPost true",
			eventID: "evt_comment_darkpost",
			body: `{
				"id": "evt_comment_darkpost",
				"type": "comment.received",
				"apiVersion": 2,
				"data": {"object": {"id": "z_acc_hosted_1:post_1:cmt_3", "platform": "twitter", "message": "ad", "ad": {"isDarkPost": true}}}
			}`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, tc.eventID, fx.now.Unix(), []byte(tc.body)))
			require.Equal(t, http.StatusOK, rec.Code)
		})
	}

	count, err := fx.service.db.NewSelect().Model((*models.ZernioWebhookReceipt)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
	require.Zero(t, fx.scheduled)
}

func TestZernioHandlerEnforcesStrictHostedTenantIsolation(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())

	t.Run("BYOK workspace account is never matched", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_byok_1", "z_acc_byok_1")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_byok_1", fx.now.Unix(), body))
		require.Equal(t, http.StatusOK, rec.Code)
	})

	t.Run("unknown backend_account_id is ignored with 200", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_unknown_1", "z_acc_unknown")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_unknown_1", fx.now.Unix(), body))
		require.Equal(t, http.StatusOK, rec.Code)
	})

	t.Run("mismatched instance key fingerprint is ignored with 200", func(t *testing.T) {
		rotatedHandler := fx.service.ZernioHandler(ZernioConfig{
			WebhookSecret:          testZernioWebhookSecret,
			InstanceKeyFingerprint: "fp-rotated-other-key",
		})
		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_wrong_fp", "z_acc_hosted_1")
		rotatedHandler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_wrong_fp", fx.now.Unix(), body))
		require.Equal(t, http.StatusOK, rec.Code)
	})

	t.Run("mismatched backend_profile_id is ignored with 200", func(t *testing.T) {
		ctx := t.Context()
		_, err := fx.service.db.NewInsert().Model(&models.Workspace{ID: "ws-profile-mismatch", Name: "Profile Mismatch"}).Exec(ctx)
		require.NoError(t, err)
		_, err = fx.service.db.ExecContext(ctx, `
			INSERT INTO publishing_connections (
				id, workspace_id, backend, instance_managed, backend_user_id, backend_workspace_id,
				profile_id, server_key_fingerprint
			) VALUES (
				'instance:ws-profile-mismatch', 'ws-profile-mismatch', 'zernio', TRUE, 'zu-pm', 'zw-pm',
				'prof-expected', 'fp-instance'
			)
		`)
		require.NoError(t, err)
		_, err = fx.service.db.NewInsert().Model(&models.SocialAccount{
			ID:                     "acc-profile-mismatch",
			WorkspaceID:            "ws-profile-mismatch",
			Slug:                   "profile-mismatch",
			Platform:               "x",
			AccountID:              "x-remote-pm",
			PublishingBackend:      models.PublishingBackendZernio,
			PublishingConnectionID: "instance:ws-profile-mismatch",
			BackendAccountID:       "z_acc_profile_mismatch",
			BackendProfileID:       "prof-stale",
			AccessTokenEnc:         []byte{},
			CapabilityCheckedAt:    fx.now.Add(-time.Hour),
			IsActive:               true,
		}).Exec(ctx)
		require.NoError(t, err)

		rec := httptest.NewRecorder()
		body := zernioCommentPayload("evt_profile_mismatch", "z_acc_profile_mismatch")
		handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_profile_mismatch", fx.now.Unix(), body))
		require.Equal(t, http.StatusOK, rec.Code)
	})

	t.Run("ambiguous multi-workspace match fails closed without writing and quotes log output", func(t *testing.T) {
		ctx := t.Context()
		_, err := fx.service.db.NewInsert().Model(&models.Workspace{ID: "ws-hosted-2", Name: "Hosted Workspace 2"}).Exec(ctx)
		require.NoError(t, err)
		_, err = fx.service.db.ExecContext(ctx, `
			INSERT INTO publishing_connections (
				id, workspace_id, backend, instance_managed, backend_user_id, backend_workspace_id,
				profile_id, server_key_fingerprint
			) VALUES (
				'instance:ws-hosted-2', 'ws-hosted-2', 'zernio', TRUE, 'zu-hosted-2', 'zw-hosted-2',
				'prof-hosted-2', 'fp-instance'
			)
		`)
		require.NoError(t, err)
		_, err = fx.service.db.NewInsert().Model(&models.SocialAccount{
			ID:                     "acc-hosted-x-dup",
			WorkspaceID:            "ws-hosted-2",
			Slug:                   "hosted-x-dup",
			Platform:               "x",
			AccountID:              "x-remote-dup",
			PublishingBackend:      models.PublishingBackendZernio,
			PublishingConnectionID: "instance:ws-hosted-2",
			BackendAccountID:       "z_acc_hosted_1",
			BackendProfileID:       "prof-hosted-2",
			AccessTokenEnc:         []byte{},
			CapabilityCheckedAt:    fx.now.Add(-time.Hour),
			IsActive:               true,
		}).Exec(ctx)
		require.NoError(t, err)

		rec := httptest.NewRecorder()
		body := zernioCommentPayload(`evt_ambiguous\ninjected`, "z_acc_hosted_1")
		logged := captureZernioLogs(t, func() {
			handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "msg_ambiguous", fx.now.Unix(), body))
		})
		require.Equal(t, http.StatusOK, rec.Code)
		require.Contains(t, logged, `platform="x"`)
		require.Contains(t, logged, `event_id="evt_ambiguous\ninjected"`)
		require.NotContains(t, logged, "\ninjected")
	})

	count, err := fx.service.db.NewSelect().Model((*models.ZernioWebhookReceipt)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
	require.Zero(t, fx.scheduled)
}

func TestZernioHappyPathDedupeProcessAndErasePayload(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())
	body := zernioCommentPayload("evt_happy_1", "z_acc_hosted_1")

	// First delivery stores encrypted receipt and schedules drain.
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, signedZernioRequest(testZernioWebhookSecret, "evt_happy_1", fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec1.Code)
	require.Equal(t, 1, fx.scheduled)

	// Duplicate delivery with same event_id dedupes cleanly.
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, signedZernioRequest(testZernioWebhookSecret, "evt_happy_1", fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec2.Code)
	require.Equal(t, 2, fx.scheduled)

	var rows []models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&rows).Scan(t.Context()))
	require.Len(t, rows, 1)
	require.Equal(t, "evt_happy_1", rows[0].EventID)
	require.Equal(t, "comment.received", rows[0].EventType)
	require.Equal(t, fx.hostedConn, rows[0].PublishingConnectionID)
	require.Equal(t, fx.hostedAcc, rows[0].SocialAccountID)
	require.NotEmpty(t, rows[0].PayloadEncrypted)
	require.NotContains(t, string(rows[0].PayloadEncrypted), "Love this launch!")
	require.True(t, rows[0].ProcessedAt.IsZero())

	// ProcessPendingZernio decrypts, calls processor with a bounded context, and erases payload after ack.
	var received []ZernioEvent
	var hasDeadline bool
	processed, err := fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(ctx context.Context, ev ZernioEvent) error {
		_, hasDeadline = ctx.Deadline()
		received = append(received, ev)
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, 1, processed)
	require.True(t, hasDeadline)
	require.Len(t, received, 1)
	require.Equal(t, "evt_happy_1", received[0].EventID)
	require.Equal(t, "comment.received", received[0].EventType)
	require.Equal(t, fx.hostedConn, received[0].PublishingConnectionID)
	require.Equal(t, fx.hostedAcc, received[0].AccountID)
	require.Equal(t, body, received[0].Payload)

	var after models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("id = ?", rows[0].ID).Scan(t.Context()))
	require.False(t, after.ProcessedAt.IsZero())
	require.Empty(t, after.PayloadEncrypted)
	require.Empty(t, after.LeaseOwner)
	require.True(t, after.LeaseUntil.IsZero())

	// Second ProcessPendingZernio pass finds nothing left.
	processed, err = fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
		t.Fatal("processor should not be invoked for already-processed receipt")
		return nil
	})
	require.NoError(t, err)
	require.Zero(t, processed)
}

func TestZernioProcessPendingRetriesWithBackoffOnError(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())
	body := zernioCommentPayload("evt_retry_1", "z_acc_hosted_1")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_retry_1", fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec.Code)

	calls := 0
	processed, err := fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
		calls++
		return errors.New("temporary downstream failure")
	})
	require.NoError(t, err)
	require.Zero(t, processed)
	require.Equal(t, 1, calls)

	var row models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&row).Where("event_id = ?", "evt_retry_1").Scan(t.Context()))
	require.True(t, row.ProcessedAt.IsZero())
	require.Equal(t, 1, row.Attempts)
	require.True(t, row.NextAttemptAt.After(fx.now))
	require.NotEmpty(t, row.PayloadEncrypted)
	require.Empty(t, row.LeaseOwner)
	require.True(t, row.LeaseUntil.IsZero())

	// Before backoff elapses, receipt is not re-claimed.
	processed, err = fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
		calls++
		return nil
	})
	require.NoError(t, err)
	require.Zero(t, processed)
	require.Equal(t, 1, calls)

	// After backoff elapses, receipt succeeds.
	fx.now = row.NextAttemptAt.Add(time.Second)
	processed, err = fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
		calls++
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, 1, processed)
	require.Equal(t, 2, calls)
}

func TestZernioRevocationAndDisconnectFenceSkipsWithoutDecrypting(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func(t *testing.T, fx *zernioFixture)
	}{
		{
			name: "connection revoked before processing",
			mutate: func(t *testing.T, fx *zernioFixture) {
				_, err := fx.service.db.ExecContext(t.Context(),
					"UPDATE publishing_connections SET revoked_at = ? WHERE id = ?",
					fx.now, fx.hostedConn,
				)
				require.NoError(t, err)
			},
		},
		{
			name: "instance key fingerprint rotated before processing",
			mutate: func(t *testing.T, fx *zernioFixture) {
				_, err := fx.service.db.ExecContext(t.Context(),
					"UPDATE publishing_connections SET server_key_fingerprint = ? WHERE id = ?",
					"fp-old-key", fx.hostedConn,
				)
				require.NoError(t, err)
			},
		},
		{
			name: "account backend_profile_id diverged from connection profile_id before processing",
			mutate: func(t *testing.T, fx *zernioFixture) {
				_, err := fx.service.db.NewUpdate().
					Model((*models.SocialAccount)(nil)).
					Set("backend_profile_id = ?", "prof-other").
					Where("id = ?", fx.hostedAcc).
					Exec(t.Context())
				require.NoError(t, err)
			},
		},
		{
			name: "account deactivated before processing",
			mutate: func(t *testing.T, fx *zernioFixture) {
				_, err := fx.service.db.NewUpdate().
					Model((*models.SocialAccount)(nil)).
					Set("is_active = FALSE").
					Where("id = ?", fx.hostedAcc).
					Exec(t.Context())
				require.NoError(t, err)
			},
		},
		{
			name: "account capability_checked_at cleared before processing",
			mutate: func(t *testing.T, fx *zernioFixture) {
				_, err := fx.service.db.NewUpdate().
					Model((*models.SocialAccount)(nil)).
					Set("capability_checked_at = NULL").
					Where("id = ?", fx.hostedAcc).
					Exec(t.Context())
				require.NoError(t, err)
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fx := newZernioFixture(t)
			handler := fx.service.ZernioHandler(testZernioConfig())
			body := zernioCommentPayload("evt_fence_1", "z_acc_hosted_1")

			rec := httptest.NewRecorder()
			handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_fence_1", fx.now.Unix(), body))
			require.Equal(t, http.StatusOK, rec.Code)

			// Corrupt the stored ciphertext to prove ProcessPendingZernio checks
			// binding validity BEFORE attempting decryption.
			_, err := fx.service.db.NewUpdate().
				Model((*models.ZernioWebhookReceipt)(nil)).
				Set("payload_encrypted = ?", []byte("corrupted-ciphertext")).
				Where("event_id = ?", "evt_fence_1").
				Exec(t.Context())
			require.NoError(t, err)

			tc.mutate(t, fx)

			calls := 0
			processed, err := fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
				calls++
				return nil
			})
			require.NoError(t, err)
			require.Equal(t, 1, processed)
			require.Zero(t, calls)

			var after models.ZernioWebhookReceipt
			require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("event_id = ?", "evt_fence_1").Scan(t.Context()))
			require.False(t, after.ProcessedAt.IsZero())
			require.Empty(t, after.PayloadEncrypted)
		})
	}
}

func TestZernioEmptyFingerprintFailsClosedWithoutErasingPendingReceipts(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())
	body := zernioCommentPayload("evt_empty_fp_drain", "z_acc_hosted_1")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_empty_fp_drain", fx.now.Unix(), body))
	require.Equal(t, http.StatusOK, rec.Code)

	var row models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&row).Where("event_id = ?", "evt_empty_fp_drain").Scan(t.Context()))

	// Direct binding check fails closed on empty fingerprint.
	valid, err := fx.service.zernioBindingStillValid(t.Context(), "   ", row)
	require.NoError(t, err)
	require.False(t, valid)

	// ProcessPendingZernio rejects empty fingerprint without claiming or erasing queued receipts.
	processed, err := fx.service.ProcessPendingZernio(t.Context(), "   ", 10, func(context.Context, ZernioEvent) error {
		t.Fatal("processor must not run without instance key fingerprint")
		return nil
	})
	require.Error(t, err)
	require.Zero(t, processed)

	var after models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("id = ?", row.ID).Scan(t.Context()))
	require.True(t, after.ProcessedAt.IsZero())
	require.NotEmpty(t, after.PayloadEncrypted)
}

func TestZernioClaimUsesFreshRowAndNextAttemptGuard(t *testing.T) {
	fx := newZernioFixture(t)
	ctx := t.Context()

	enc1, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload("evt_claim_1", "z_acc_hosted_1")))
	require.NoError(t, err)
	enc2, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload("evt_claim_2", "z_acc_hosted_1")))
	require.NoError(t, err)
	enc3, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload("evt_claim_3", "z_acc_hosted_1")))
	require.NoError(t, err)

	for _, row := range []*models.ZernioWebhookReceipt{
		{
			ID:                     "r-claim-1",
			EventID:                "evt_claim_1",
			EventType:              "comment.received",
			PublishingConnectionID: fx.hostedConn,
			SocialAccountID:        fx.hostedAcc,
			PayloadEncrypted:       enc1,
			CreatedAt:              fx.now.Add(-3 * time.Minute),
			NextAttemptAt:          fx.now.Add(-3 * time.Minute),
		},
		{
			ID:                     "r-claim-2",
			EventID:                "evt_claim_2",
			EventType:              "comment.received",
			PublishingConnectionID: fx.hostedConn,
			SocialAccountID:        fx.hostedAcc,
			PayloadEncrypted:       enc2,
			CreatedAt:              fx.now.Add(-2 * time.Minute),
			NextAttemptAt:          fx.now.Add(-2 * time.Minute),
		},
		{
			ID:                     "r-claim-3",
			EventID:                "evt_claim_3",
			EventType:              "comment.received",
			PublishingConnectionID: fx.hostedConn,
			SocialAccountID:        fx.hostedAcc,
			PayloadEncrypted:       enc3,
			CreatedAt:              fx.now.Add(-1 * time.Minute),
			NextAttemptAt:          fx.now.Add(-1 * time.Minute),
		},
	} {
		_, err := fx.service.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	var seen []string
	processed, err := fx.service.ProcessPendingZernio(ctx, testZernioInstanceFingerprint, 10, func(cbCtx context.Context, ev ZernioEvent) error {
		seen = append(seen, ev.EventID)
		switch ev.EventID {
		case "evt_claim_1":
			// Between candidate selection and claim:
			// 1. Push evt_claim_2's next_attempt_at into the future so claim must skip it.
			_, err := fx.service.db.NewUpdate().
				Model((*models.ZernioWebhookReceipt)(nil)).
				Set("next_attempt_at = ?", fx.now.Add(10*time.Minute)).
				Where("id = ?", "r-claim-2").
				Exec(cbCtx)
			require.NoError(t, err)
			// 2. Advance evt_claim_3's attempts in DB to 5 so claim Returning("*") uses 5 -> 6, not stale 0 -> 1.
			_, err = fx.service.db.NewUpdate().
				Model((*models.ZernioWebhookReceipt)(nil)).
				Set("attempts = ?", 5).
				Where("id = ?", "r-claim-3").
				Exec(cbCtx)
			require.NoError(t, err)
			return nil
		case "evt_claim_3":
			return errors.New("transient downstream error")
		default:
			t.Fatalf("unexpected event processed: %s", ev.EventID)
			return nil
		}
	})
	require.NoError(t, err)
	require.Equal(t, 1, processed)
	require.Equal(t, []string{"evt_claim_1", "evt_claim_3"}, seen)

	var row3 models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&row3).Where("id = ?", "r-claim-3").Scan(ctx))
	require.Equal(t, 6, row3.Attempts)
	require.True(t, row3.ProcessedAt.IsZero())
}

func TestZernioOrdersByNextAttemptAndCapsRetriesAndPermanentDecryptFailures(t *testing.T) {
	t.Run("orders by next_attempt_at ASC before created_at ASC so older retries do not starve newer ready receipts", func(t *testing.T) {
		fx := newZernioFixture(t)
		ctx := t.Context()

		encOlder := func(id string) []byte {
			enc, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload(id, "z_acc_hosted_1")))
			require.NoError(t, err)
			return enc
		}
		for _, row := range []*models.ZernioWebhookReceipt{
			{
				ID:                     "r-older-later-attempt",
				EventID:                "evt_older_later",
				EventType:              "comment.received",
				PublishingConnectionID: fx.hostedConn,
				SocialAccountID:        fx.hostedAcc,
				PayloadEncrypted:       encOlder("evt_older_later"),
				CreatedAt:              fx.now.Add(-30 * time.Minute),
				NextAttemptAt:          fx.now.Add(-1 * time.Minute),
			},
			{
				ID:                     "r-newer-earlier-attempt",
				EventID:                "evt_newer_earlier",
				EventType:              "comment.received",
				PublishingConnectionID: fx.hostedConn,
				SocialAccountID:        fx.hostedAcc,
				PayloadEncrypted:       encOlder("evt_newer_earlier"),
				CreatedAt:              fx.now.Add(-5 * time.Minute),
				NextAttemptAt:          fx.now.Add(-5 * time.Minute),
			},
		} {
			_, err := fx.service.db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}

		var seen []string
		processed, err := fx.service.ProcessPendingZernio(ctx, testZernioInstanceFingerprint, 1, func(_ context.Context, ev ZernioEvent) error {
			seen = append(seen, ev.EventID)
			return nil
		})
		require.NoError(t, err)
		require.Equal(t, 1, processed)
		require.Equal(t, []string{"evt_newer_earlier"}, seen)
	})

	t.Run("caps retries at maxZernioReceiptAttempts and marks terminal with safe diagnostic log", func(t *testing.T) {
		fx := newZernioFixture(t)
		ctx := t.Context()

		enc, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload("evt_cap_1", "z_acc_hosted_1")))
		require.NoError(t, err)
		_, err = fx.service.db.NewInsert().Model(&models.ZernioWebhookReceipt{
			ID:                     "r-cap-1",
			EventID:                "evt_cap_1",
			EventType:              "comment.received",
			PublishingConnectionID: fx.hostedConn,
			SocialAccountID:        fx.hostedAcc,
			PayloadEncrypted:       enc,
			CreatedAt:              fx.now.Add(-time.Hour),
			Attempts:               maxZernioReceiptAttempts - 1,
			NextAttemptAt:          fx.now.Add(-time.Minute),
		}).Exec(ctx)
		require.NoError(t, err)

		var processed int
		var runErr error
		logged := captureZernioLogs(t, func() {
			processed, runErr = fx.service.ProcessPendingZernio(ctx, testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
				return errors.New("persistent downstream error with sensitive secret-token-123")
			})
		})
		require.NoError(t, runErr)
		require.Zero(t, processed)

		var after models.ZernioWebhookReceipt
		require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("id = ?", "r-cap-1").Scan(ctx))
		require.False(t, after.ProcessedAt.IsZero())
		require.Empty(t, after.PayloadEncrypted)
		require.Equal(t, maxZernioReceiptAttempts, after.Attempts)
		require.Contains(t, logged, `event_id="evt_cap_1"`)
		require.Contains(t, logged, `account="acc-hosted-x"`)
		require.Contains(t, logged, `attempts=12`)
		require.NotContains(t, logged, "Love this launch!")
		require.NotContains(t, logged, "secret-token-123")
	})

	t.Run("permanent decryption failure marks terminal immediately and erases payload", func(t *testing.T) {
		fx := newZernioFixture(t)
		ctx := t.Context()

		_, err := fx.service.db.NewInsert().Model(&models.ZernioWebhookReceipt{
			ID:                     "r-decrypt-fail",
			EventID:                "evt_decrypt_fail",
			EventType:              "comment.received",
			PublishingConnectionID: fx.hostedConn,
			SocialAccountID:        fx.hostedAcc,
			PayloadEncrypted:       []byte("corrupted-ciphertext"),
			CreatedAt:              fx.now.Add(-time.Minute),
			NextAttemptAt:          fx.now.Add(-time.Minute),
		}).Exec(ctx)
		require.NoError(t, err)

		var processed int
		var runErr error
		logged := captureZernioLogs(t, func() {
			processed, runErr = fx.service.ProcessPendingZernio(ctx, testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
				t.Fatal("processor must not run on decryption failure")
				return nil
			})
		})
		require.NoError(t, runErr)
		require.Zero(t, processed)

		var after models.ZernioWebhookReceipt
		require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("id = ?", "r-decrypt-fail").Scan(ctx))
		require.False(t, after.ProcessedAt.IsZero())
		require.Empty(t, after.PayloadEncrypted)
		require.Equal(t, 1, after.Attempts)
		require.Contains(t, logged, `event_id="evt_decrypt_fail"`)
		require.Contains(t, logged, `account="acc-hosted-x"`)
		require.Contains(t, logged, `attempts=1`)
	})
}

func TestZernioReceiptThatStopsTheWorkerEnds(t *testing.T) {
	fx := newZernioFixture(t)
	handler := fx.service.ZernioHandler(testZernioConfig())
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_stops", fx.now.Unix(), zernioCommentPayload("evt_stops", "z_acc_hosted_1")))
	require.Equal(t, http.StatusOK, rec.Code)

	starts := 0
	for range maxZernioReceiptAttempts + 1 {
		func() {
			defer func() { _ = recover() }()
			_, err := fx.service.ProcessPendingZernio(t.Context(), testZernioInstanceFingerprint, 10, func(context.Context, ZernioEvent) error {
				starts++
				panic("worker stopped")
			})
			require.NoError(t, err)
		}()
		fx.now = fx.now.Add(time.Hour)
	}
	require.Equal(t, maxZernioReceiptAttempts, starts)
	var row models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&row).Where("event_id = ?", "evt_stops").Scan(t.Context()))
	require.False(t, row.ProcessedAt.IsZero())
	require.Empty(t, row.PayloadEncrypted)
}

func TestZernioProcessPendingDoesNotCountWhenLeaseLostBeforeAck(t *testing.T) {
	fx := newZernioFixture(t)
	ctx := t.Context()

	enc, err := fx.service.encryptor.Encrypt(string(zernioCommentPayload("evt_lease_lost", "z_acc_hosted_1")))
	require.NoError(t, err)
	_, err = fx.service.db.NewInsert().Model(&models.ZernioWebhookReceipt{
		ID:                     "r-lease-lost",
		EventID:                "evt_lease_lost",
		EventType:              "comment.received",
		PublishingConnectionID: fx.hostedConn,
		SocialAccountID:        fx.hostedAcc,
		PayloadEncrypted:       enc,
		CreatedAt:              fx.now.Add(-time.Minute),
		NextAttemptAt:          fx.now.Add(-time.Minute),
	}).Exec(ctx)
	require.NoError(t, err)

	processed, err := fx.service.ProcessPendingZernio(ctx, testZernioInstanceFingerprint, 10, func(cbCtx context.Context, _ ZernioEvent) error {
		// Simulate another worker stealing the expired lease before this worker finalizes.
		_, err := fx.service.db.NewUpdate().
			Model((*models.ZernioWebhookReceipt)(nil)).
			Set("lease_owner = ?", "other-worker").
			Set("lease_until = ?", fx.now.Add(2*time.Minute)).
			Where("id = ?", "r-lease-lost").
			Exec(cbCtx)
		require.NoError(t, err)
		return nil
	})
	require.NoError(t, err)
	require.Zero(t, processed)

	var after models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&after).Where("id = ?", "r-lease-lost").Scan(ctx))
	require.True(t, after.ProcessedAt.IsZero())
	require.Equal(t, "other-worker", after.LeaseOwner)
	require.NotEmpty(t, after.PayloadEncrypted)
}

func TestZernioHandlerReturns503WhenSchedulerUnavailable(t *testing.T) {
	fx := newZernioFixture(t)
	fx.service.SetReceiptScheduler(nil)
	handler := fx.service.ZernioHandler(testZernioConfig())
	body := zernioCommentPayload("evt_nosched", "z_acc_hosted_1")

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, signedZernioRequest(testZernioWebhookSecret, "evt_nosched", fx.now.Unix(), body))
	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
}

func TestPruneZernioDeletesOnlyOldProcessedReceipts(t *testing.T) {
	fx := newZernioFixture(t)
	ctx := t.Context()

	oldProcessed := models.ZernioWebhookReceipt{
		ID:                     "r-old-done",
		EventID:                "evt_old_done",
		EventType:              "comment.received",
		PublishingConnectionID: fx.hostedConn,
		SocialAccountID:        fx.hostedAcc,
		PayloadEncrypted:       []byte{},
		CreatedAt:              fx.now.Add(-10 * 24 * time.Hour),
		ProcessedAt:            fx.now.Add(-8 * 24 * time.Hour),
		NextAttemptAt:          fx.now.Add(-10 * 24 * time.Hour),
	}
	recentProcessed := models.ZernioWebhookReceipt{
		ID:                     "r-recent-done",
		EventID:                "evt_recent_done",
		EventType:              "comment.received",
		PublishingConnectionID: fx.hostedConn,
		SocialAccountID:        fx.hostedAcc,
		PayloadEncrypted:       []byte{},
		CreatedAt:              fx.now.Add(-3 * 24 * time.Hour),
		ProcessedAt:            fx.now.Add(-2 * 24 * time.Hour),
		NextAttemptAt:          fx.now.Add(-3 * 24 * time.Hour),
	}
	oldPending := models.ZernioWebhookReceipt{
		ID:                     "r-old-pending",
		EventID:                "evt_old_pending",
		EventType:              "comment.received",
		PublishingConnectionID: fx.hostedConn,
		SocialAccountID:        fx.hostedAcc,
		PayloadEncrypted:       []byte("still-pending"),
		CreatedAt:              fx.now.Add(-10 * 24 * time.Hour),
		NextAttemptAt:          fx.now.Add(-10 * 24 * time.Hour),
	}
	for _, row := range []*models.ZernioWebhookReceipt{&oldProcessed, &recentProcessed, &oldPending} {
		_, err := fx.service.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	require.NoError(t, fx.service.PruneZernio(ctx))

	var remaining []models.ZernioWebhookReceipt
	require.NoError(t, fx.service.db.NewSelect().Model(&remaining).Order("id ASC").Scan(ctx))
	require.Len(t, remaining, 2)
	require.Equal(t, "r-old-pending", remaining[0].ID)
	require.Equal(t, "r-recent-done", remaining[1].ID)
}
