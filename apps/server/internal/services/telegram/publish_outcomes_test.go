package telegram

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// partialSend publishes an image whose caption spills into a second message,
// through the real write fence.
type partialSend struct {
	db            *bun.DB
	service       *Service
	photos, texts int
	photo, text   func(http.ResponseWriter)
	member        string
}

func sendOK(id string) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) { _, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":`+id+`}}`) }
}

func sendStatus(status int) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) { http.Error(w, `{"ok":false}`, status) }
}

func newPartialSend(t *testing.T) *partialSend {
	t.Helper()
	db := testdb.NewNoFK(t) // Only the connection and the write matter here.
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.TelegramConnection{
		SocialAccountID: "account-1", WorkspaceID: "workspace-1", ChatID: "-100123", ChatType: "channel",
		InstalledAt: now, CoverageStartedAt: now, CoverageKind: CoverageSinceInstallation, PermissionsVerifiedAt: now, CreatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	s := &partialSend{db: db, photo: sendOK("41"), text: sendOK("42"), member: `{"status":"administrator","can_post_messages":true}`}
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		switch strings.TrimPrefix(r.URL.Path, "/bottoken/") {
		case "getMe":
			_, _ = io.WriteString(w, `{"ok":true,"result":{"id":7}}`)
		case "getChat":
			_, _ = io.WriteString(w, `{"ok":true,"result":{"id":-100123,"type":"channel"}}`)
		case "getChatMember":
			_, _ = io.WriteString(w, `{"ok":true,"result":`+s.member+`}`)
		case "sendPhoto":
			s.photos++
			s.photo(w)
		case "sendMessage":
			s.texts++
			s.text(w)
		}
	}))
	t.Cleanup(provider.Close)
	api := NewHTTPBotAPI("token", provider.Client())
	api.baseURL = provider.URL
	s.service = NewService(db, api, "testbot", "secret")
	return s
}

func (s *partialSend) run(t *testing.T) (platform.PublishResult, error) {
	t.Helper()
	fingerprint, err := providerwrite.Fingerprint("telegram", "image")
	require.NoError(t, err)
	input := providerwrite.Input{
		OperationID: "operation-1", WorkspaceID: "workspace-1", SocialAccountID: "account-1", TargetKey: "chat",
		Provider: "telegram", Operation: "publish", PayloadFingerprint: fingerprint,
	}
	return providerwrite.New(s.db).Execute(t.Context(), input, func(ctx context.Context, control *providerwrite.Control) (platform.PublishResult, error) {
		return s.publish(ctx, control.BindPublishRequest, "")
	}, nil, func(ctx context.Context, control *providerwrite.Control, reference string) (platform.PublishResult, error) {
		return s.publish(ctx, control.BindPublishRequest, reference)
	})
}

func (s *partialSend) publish(ctx context.Context, bind func(*platform.PublishRequest), reference string) (platform.PublishResult, error) {
	req := &platform.PublishRequest{
		Content: strings.Repeat("a", telegramCaptionLimit+1), RenditionID: "rendition-1", OperationID: "operation-1",
		Settings: map[string]interface{}{"chat_id": "-100123"},
	}
	bind(req)
	media := []platform.UploadMediaRequest{{MimeType: "image/png", Size: 3, Reader: strings.NewReader("png")}}
	if reference != "" {
		return s.service.ResumePublishWithMedia(ctx, "", "-100123", req, media, reference)
	}
	return s.service.PublishWithMedia(ctx, "", "-100123", req, media)
}

func (s *partialSend) attempt(t *testing.T) models.ProviderWriteAttempt {
	t.Helper()
	var attempt models.ProviderWriteAttempt
	require.NoError(t, s.db.NewSelect().Model(&attempt).Order("attempt_number DESC").Limit(1).Scan(t.Context()))
	return attempt
}

// waitOver lets the next run look at a pending write at once.
func (s *partialSend) waitOver(t *testing.T) {
	t.Helper()
	_, err := s.db.NewRaw("UPDATE provider_write_attempts SET reconcile_after = NULL").Exec(t.Context())
	require.NoError(t, err)
}

func TestTelegramSendsTheRestAfterARefusedMessage(t *testing.T) {
	for _, status := range []int{http.StatusBadRequest, http.StatusTooManyRequests} {
		for _, interrupted := range []bool{false, true} {
			name := http.StatusText(status)
			if interrupted {
				name += " after an interrupted worker"
			}
			t.Run(name, func(t *testing.T) {
				s := newPartialSend(t)
				s.text = sendStatus(status)
				_, err := s.run(t)
				require.Error(t, err)
				attempt := s.attempt(t)
				require.Equal(t, providerwrite.StatusSending, attempt.Status)
				require.Equal(t, string(platform.PublishRetryReconcileOnly), attempt.RetrySafety)
				require.Equal(t, "41", attempt.ExternalID)

				s.text = sendOK("42")
				s.waitOver(t)
				if interrupted {
					_, err = s.db.NewRaw("UPDATE provider_write_attempts SET status = ?", providerwrite.StatusAmbiguous).Exec(t.Context())
					require.NoError(t, err)
				}
				result, err := s.run(t)
				require.NoError(t, err)
				require.Equal(t, "41", result.ExternalID)
				require.Equal(t, 1, s.photos, "the live image is never sent again")
				require.Equal(t, 2, s.texts)
			})
		}
	}
}

func TestTelegramStopsWhenALaterMessageMayBeLive(t *testing.T) {
	for _, status := range []int{http.StatusRequestTimeout, http.StatusBadGateway} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			s := newPartialSend(t)
			s.text = sendStatus(status)
			for range 2 {
				_, err := s.run(t)
				require.Error(t, err)
				attempt := s.attempt(t)
				require.Equal(t, providerwrite.StatusAmbiguous, attempt.Status)
				require.Equal(t, string(platform.PublishRetryNever), attempt.RetrySafety)
				require.Equal(t, "41", attempt.ExternalID)
			}
			require.Equal(t, 1, s.photos)
			require.Equal(t, 1, s.texts)
		})
	}
}

// The receipt says the message was on its way when the worker stopped.
func TestTelegramDoesNotRepeatAMessageItsWorkerWasSending(t *testing.T) {
	s := newPartialSend(t)
	s.text = sendStatus(http.StatusTooManyRequests)
	_, err := s.run(t)
	require.Error(t, err)
	s.waitOver(t)
	_, err = s.db.NewRaw("UPDATE telegram_publish_receipts SET status = 'sending' WHERE request_index = 1").Exec(t.Context())
	require.NoError(t, err)
	s.text = sendOK("42")
	_, err = s.run(t)
	require.ErrorIs(t, err, ErrPublishAmbiguous)
	attempt := s.attempt(t)
	require.Equal(t, providerwrite.StatusAmbiguous, attempt.Status)
	require.Equal(t, string(platform.PublishRetryNever), attempt.RetrySafety)
	require.Equal(t, 1, s.texts)
}

func TestTelegramKeepsALivePostOpenWhenTheBotIsRemoved(t *testing.T) {
	s := newPartialSend(t)
	s.text = sendStatus(http.StatusTooManyRequests)
	_, err := s.run(t)
	require.Error(t, err)
	s.waitOver(t)
	s.member = `{"status":"left"}`
	_, err = s.run(t)
	require.Error(t, err)
	attempt := s.attempt(t)
	require.Equal(t, providerwrite.StatusSending, attempt.Status)
	require.Equal(t, "41", attempt.ExternalID)
	require.Equal(t, 1, s.texts)
}

func TestTelegramFirstMessageOutcome(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		want   string
		retry  platform.PublishRetrySafety
	}{
		{"refused", http.StatusBadRequest, providerwrite.StatusDefiniteFailure, platform.PublishRetrySafe},
		{"rate limited", http.StatusTooManyRequests, providerwrite.StatusDefiniteFailure, platform.PublishRetrySafe},
		{"timed out", http.StatusRequestTimeout, providerwrite.StatusAmbiguous, platform.PublishRetryNever},
		{"conflict", http.StatusConflict, providerwrite.StatusAmbiguous, platform.PublishRetryNever},
		{"server error", http.StatusBadGateway, providerwrite.StatusAmbiguous, platform.PublishRetryNever},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := newPartialSend(t)
			s.photo = sendStatus(tc.status)
			_, err := s.run(t)
			require.Error(t, err)
			attempt := s.attempt(t)
			require.Equal(t, tc.want, attempt.Status)
			require.Equal(t, string(tc.retry), attempt.RetrySafety)
			require.Zero(t, s.texts)

			// Only a refused message may go out again.
			s.photo = sendOK("41")
			_, err = s.run(t)
			if tc.want == providerwrite.StatusDefiniteFailure {
				require.NoError(t, err)
				require.Equal(t, 2, s.photos)
				return
			}
			require.Error(t, err)
			require.Equal(t, 1, s.photos)
		})
	}
}
