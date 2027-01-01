package providerinbox

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
)

const maxZernioReceiptAttempts = 12

var (
	errZernioReceiptDecrypt       = errors.New("provider receipt decryption failed")
	errZernioReceiptAttemptsSpent = errors.New("provider receipt has no attempts left")
)

// ZernioConfig configures Hosted Zernio webhook intake verification and
// instance-key binding checks.
type ZernioConfig struct {
	WebhookSecret          string
	InstanceKeyFingerprint string
}

// ZernioEvent is decrypted only for the processing callback. Never log Payload.
// A callback must be idempotent: a process can stop after apply and before ack.
type ZernioEvent struct {
	EventID                string
	EventType              string
	PublishingConnectionID string
	AccountID              string
	Payload                []byte
}

type ZernioProcessor func(context.Context, ZernioEvent) error

// ZernioHandler serves signed Hosted Zernio webhook intake for instance-managed
// connections only. BYOK workspace connections are never matched here, and
// events are persisted encrypted for asynchronous processing before acking.
func (s *Service) ZernioHandler(cfg ZernioConfig) http.Handler {
	trimmedSecret := strings.TrimSpace(cfg.WebhookSecret)
	trimmedFingerprint := strings.TrimSpace(cfg.InstanceKeyFingerprint)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", http.MethodPost)
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if s.db == nil || s.encryptor == nil || trimmedSecret == "" || trimmedFingerprint == "" {
			http.Error(w, "Zernio webhook is not configured", http.StatusServiceUnavailable)
			return
		}
		s.receiveZernio(w, r, trimmedSecret, trimmedFingerprint)
	})
}

func (s *Service) receiveZernio(w http.ResponseWriter, r *http.Request, secret, instanceKeyFingerprint string) {
	body, err := bounded.Prefix(http.MaxBytesReader(w, r.Body, MaxBodyBytes), MaxBodyBytes+1)
	if err != nil {
		var maxBytesErr *http.MaxBytesError
		if errors.As(err, &maxBytesErr) {
			http.Error(w, "Callback body too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "Invalid callback body", http.StatusBadRequest)
		return
	}

	webhookID := strings.TrimSpace(r.Header.Get("webhook-id"))
	if err := zernio.VerifyWebhookSignature(
		secret,
		webhookID,
		r.Header.Get("webhook-timestamp"),
		r.Header.Get("webhook-signature"),
		body,
		s.now(),
	); err != nil {
		http.Error(w, "Invalid signature", http.StatusForbidden)
		return
	}

	event, isComment, err := zernio.ParseWebhookCommentEvent(body)
	if err != nil {
		http.Error(w, "Invalid callback payload", http.StatusBadRequest)
		return
	}
	if !isComment || event.Test || event.IsLive || event.IsDarkPostAd {
		w.WriteHeader(http.StatusOK)
		return
	}

	eventID := strings.TrimSpace(event.EventID)
	if eventID == "" || len(eventID) > 255 {
		http.Error(w, "Invalid callback payload", http.StatusBadRequest)
		return
	}

	if err := s.acceptZernio(r.Context(), instanceKeyFingerprint, eventID, event, body); err != nil {
		http.Error(w, "Callback persistence unavailable", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusOK)
}

func (s *Service) acceptZernio(ctx context.Context, instanceKeyFingerprint, eventID string, event zernio.WebhookCommentEvent, body []byte) error {
	instanceKeyFingerprint = strings.TrimSpace(instanceKeyFingerprint)
	if instanceKeyFingerprint == "" {
		return errors.New("instance key fingerprint unavailable")
	}
	var accounts []models.SocialAccount
	query := s.db.NewSelect().
		Model(&accounts).
		Join("JOIN publishing_connections AS c ON c.id = social_account.publishing_connection_id AND c.workspace_id = social_account.workspace_id").
		Where("c.backend = ?", models.PublishingBackendZernio).
		Where("c.instance_managed = TRUE").
		Where("c.revoked_at IS NULL").
		Where("c.server_key_fingerprint = ?", instanceKeyFingerprint).
		Where("c.profile_id <> '' AND social_account.backend_profile_id = c.profile_id").
		Where("social_account.publishing_backend = ?", models.PublishingBackendZernio).
		Where("social_account.backend_account_id = ?", event.ZernioAccountID).
		Where("social_account.is_active = TRUE").
		Where("social_account.capability_checked_at IS NOT NULL")
	if event.Platform != "" {
		query = query.Where("social_account.platform = ?", event.Platform)
	}
	err := query.Limit(2).Scan(ctx)
	if err != nil {
		return err
	}
	if len(accounts) == 0 {
		return nil
	}
	if len(accounts) > 1 {
		log.Printf("providerinbox: zernio webhook matched multiple instance-managed accounts for platform=%q; ignoring ambiguous event_id=%q", event.Platform, eventID)
		return nil
	}

	if s.scheduleReceipts == nil {
		return errors.New("provider receipt scheduler unavailable")
	}

	encrypted, err := s.encryptor.Encrypt(string(body))
	if err != nil {
		return err
	}
	now := s.now()
	row := models.ZernioWebhookReceipt{
		ID:                     uuid.NewString(),
		EventID:                eventID,
		EventType:              event.Type,
		PublishingConnectionID: accounts[0].PublishingConnectionID,
		SocialAccountID:        accounts[0].ID,
		PayloadEncrypted:       encrypted,
		CreatedAt:              now,
		NextAttemptAt:          now,
	}
	if _, err := s.db.NewInsert().Model(&row).On("CONFLICT (event_id) DO NOTHING").Exec(ctx); err != nil {
		return err
	}
	return s.scheduleReceipts(ctx)
}

// ProcessPendingZernio claims at most limit pending Zernio webhook receipts
// with a 1-minute lease, re-verifies the instance-managed connection and
// account binding before decrypting, and retains failures for bounded
// exponential backoff retry.
func (s *Service) ProcessPendingZernio(ctx context.Context, instanceKeyFingerprint string, limit int, process ZernioProcessor) (int, error) {
	trimmedFingerprint := strings.TrimSpace(instanceKeyFingerprint)
	if process == nil || s.encryptor == nil || s.db == nil || trimmedFingerprint == "" {
		return 0, errors.New("provider inbox processor unavailable")
	}
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	now := s.now()
	var candidates []models.ZernioWebhookReceipt
	if err := s.db.NewSelect().
		Model(&candidates).
		Where("processed_at IS NULL AND next_attempt_at <= ? AND (lease_until IS NULL OR lease_until <= ?)", now, now).
		Order("next_attempt_at ASC", "created_at ASC").
		Limit(int64(limit)).
		Scan(ctx); err != nil {
		return 0, err
	}
	count := 0
	for _, candidate := range candidates {
		owner := uuid.NewString()
		claimed, ok, err := s.claimZernioReceipt(ctx, candidate, owner)
		if err != nil {
			return count, err
		}
		if !ok {
			continue
		}
		applyErr := errZernioReceiptAttemptsSpent
		if claimed.Attempts <= maxZernioReceiptAttempts {
			applyErr = s.processZernioReceipt(ctx, trimmedFingerprint, claimed, process)
		}
		processed, err := s.finalizeZernioReceipt(ctx, claimed, owner, applyErr)
		if err != nil {
			return count, err
		}
		if processed {
			count++
		}
	}
	return count, nil
}

func (s *Service) claimZernioReceipt(ctx context.Context, candidate models.ZernioWebhookReceipt, owner string) (models.ZernioWebhookReceipt, bool, error) {
	now := s.now()
	var claimed models.ZernioWebhookReceipt
	err := s.db.NewUpdate().
		Model(&claimed).
		Set("lease_owner = ?", owner).
		Set("lease_until = ?", now.Add(time.Minute)).
		Set("attempts = attempts + 1").
		Set("next_attempt_at = ?", now.Add(receiptRetryDelay(candidate.Attempts+1))).
		Where("id = ? AND processed_at IS NULL AND next_attempt_at <= ? AND (lease_until IS NULL OR lease_until <= ?)", candidate.ID, now, now).
		Returning("*").
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return models.ZernioWebhookReceipt{}, false, nil
	}
	if err != nil {
		return models.ZernioWebhookReceipt{}, false, err
	}
	return claimed, true, nil
}

func (s *Service) finalizeZernioReceipt(ctx context.Context, claimed models.ZernioWebhookReceipt, owner string, applyErr error) (bool, error) {
	update := s.db.NewUpdate().
		Model((*models.ZernioWebhookReceipt)(nil)).
		Set("lease_owner = ''").
		Set("lease_until = NULL").
		Where("id = ? AND lease_owner = ?", claimed.ID, owner)
	terminal := applyErr != nil && (errors.Is(applyErr, errZernioReceiptDecrypt) || claimed.Attempts >= maxZernioReceiptAttempts)
	if applyErr == nil || terminal {
		update = update.Set("processed_at = ?", s.now()).Set("payload_encrypted = ?", []byte{})
	} else {
		update = update.Set("next_attempt_at = ?", s.now().Add(receiptRetryDelay(claimed.Attempts)))
	}
	res, err := update.Exec(ctx)
	if err != nil {
		return false, err
	}
	rows, err := res.RowsAffected()
	if err != nil || rows == 0 {
		return false, err
	}
	if applyErr == nil {
		return true, nil
	}
	if terminal {
		log.Printf("providerinbox: zernio webhook receipt abandoned event_id=%q account=%q attempts=%d", claimed.EventID, claimed.SocialAccountID, claimed.Attempts)
	}
	return false, nil
}

// Recheck authorization before decrypting a Zernio receipt from a prior process.
func (s *Service) processZernioReceipt(ctx context.Context, instanceKeyFingerprint string, claimed models.ZernioWebhookReceipt, process ZernioProcessor) error {
	applyCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	valid, err := s.zernioBindingStillValid(applyCtx, instanceKeyFingerprint, claimed)
	if err != nil {
		return err
	}
	if !valid {
		return nil
	}
	payload, err := s.encryptor.Decrypt(claimed.PayloadEncrypted)
	if err != nil {
		return errZernioReceiptDecrypt
	}
	return process(applyCtx, ZernioEvent{
		EventID:                claimed.EventID,
		EventType:              claimed.EventType,
		PublishingConnectionID: claimed.PublishingConnectionID,
		AccountID:              claimed.SocialAccountID,
		Payload:                []byte(payload),
	})
}

func (s *Service) zernioBindingStillValid(ctx context.Context, instanceKeyFingerprint string, row models.ZernioWebhookReceipt) (bool, error) {
	instanceKeyFingerprint = strings.TrimSpace(instanceKeyFingerprint)
	if instanceKeyFingerprint == "" {
		return false, nil
	}
	return s.db.NewSelect().
		TableExpr("social_accounts AS a").
		Join("JOIN publishing_connections AS c ON c.id = a.publishing_connection_id AND c.workspace_id = a.workspace_id").
		Where("c.id = ?", row.PublishingConnectionID).
		Where("c.backend = ?", models.PublishingBackendZernio).
		Where("c.instance_managed = TRUE").
		Where("c.revoked_at IS NULL").
		Where("c.server_key_fingerprint = ?", instanceKeyFingerprint).
		Where("c.profile_id <> '' AND a.backend_profile_id = c.profile_id").
		Where("a.id = ?", row.SocialAccountID).
		Where("a.publishing_connection_id = ?", row.PublishingConnectionID).
		Where("a.publishing_backend = ?", models.PublishingBackendZernio).
		Where("a.is_active = TRUE").
		Where("a.capability_checked_at IS NOT NULL").
		Exists(ctx)
}

// PruneZernio removes acknowledged Zernio webhook receipts older than seven
// days. Pending and failed receipts remain inspectable and retryable.
func (s *Service) PruneZernio(ctx context.Context) error {
	_, err := s.db.NewDelete().
		Model((*models.ZernioWebhookReceipt)(nil)).
		Where("processed_at IS NOT NULL AND processed_at < ?", s.now().Add(-7*24*time.Hour)).
		Exec(ctx)
	return err
}
