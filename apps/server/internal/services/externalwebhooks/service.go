// Package externalwebhooks owns durable, signed delivery of OpenPost events to
// external applications. Authorization grants and delivery retries deliberately
// have separate lifecycles.
package externalwebhooks

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/delegatedaccess"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/uptrace/bun"
)

const (
	StatusPending   = "pending"
	StatusDelivered = "delivered"
	StatusFailed    = "failed"
	StatusCancelled = "cancelled"
)

var ErrInvalidSubscription = errors.New("invalid webhook subscription")

var webhookURLPolicy = netguard.URLPolicy{Label: "webhook URL", AllowedSchemes: []string{"https"}, AllowCustomPorts: true}

type Service struct {
	db          *bun.DB
	encryptor   *servicecrypto.TokenEncryptor
	httpClient  *http.Client
	now         func() time.Time
	validateURL func(context.Context, *url.URL) error
}

type CreateInput struct {
	InstallationID, WorkspaceID, URL string
	EventTypes                       []string
}

type CreateResult struct {
	Subscription models.ExternalWebhookSubscription
	Secret       string
}

type deliveryPayload struct {
	DeliveryID string `json:"delivery_id"`
}

func NewService(db *bun.DB, encryptor *servicecrypto.TokenEncryptor) *Service {
	return &Service{db: db, encryptor: encryptor, httpClient: netguard.NewHTTPClient(15*time.Second, webhookURLPolicy, netguard.WithNoRedirects()), now: func() time.Time { return time.Now().UTC() }, validateURL: func(ctx context.Context, value *url.URL) error {
		return netguard.ValidateURL(ctx, value, webhookURLPolicy)
	}}
}

func (s *Service) Create(ctx context.Context, input CreateInput) (*CreateResult, error) {
	if s.encryptor == nil || strings.TrimSpace(input.InstallationID) == "" || strings.TrimSpace(input.WorkspaceID) == "" {
		return nil, ErrInvalidSubscription
	}
	parsed, err := url.Parse(strings.TrimSpace(input.URL))
	if err != nil || s.validateURL(ctx, parsed) != nil {
		return nil, ErrInvalidSubscription
	}
	events := uniqueSorted(input.EventTypes)
	if len(events) == 0 {
		return nil, ErrInvalidSubscription
	}
	allowed, err := subscriptionGrantAllowed(ctx, s.db, input.InstallationID, input.WorkspaceID)
	if err != nil || !allowed {
		return nil, ErrInvalidSubscription
	}
	secret, err := webhookSecret()
	if err != nil {
		return nil, err
	}
	ciphertext, err := s.encryptor.Encrypt(secret)
	if err != nil {
		return nil, err
	}
	now := s.now()
	subscription := models.ExternalWebhookSubscription{
		ID: uuid.NewString(), InstallationID: strings.TrimSpace(input.InstallationID), WorkspaceID: strings.TrimSpace(input.WorkspaceID),
		URL: parsed.String(), SecretHash: hash(secret), SecretEncrypted: ciphertext, EventTypes: strings.Join(events, " "), CreatedAt: now,
	}
	if _, err := s.db.NewInsert().Model(&subscription).Exec(ctx); err != nil {
		return nil, err
	}
	return &CreateResult{Subscription: subscription, Secret: secret}, nil
}

func (s *Service) List(ctx context.Context, installationID string) ([]models.ExternalWebhookSubscription, error) {
	var subscriptions []models.ExternalWebhookSubscription
	err := s.db.NewSelect().Model(&subscriptions).Where("installation_id = ?", strings.TrimSpace(installationID)).Order("created_at DESC").Scan(ctx)
	if err != nil {
		return nil, err
	}
	return authorizedSubscriptions(ctx, s.db, subscriptions)
}

func (s *Service) Revoke(ctx context.Context, installationID, subscriptionID string) error {
	// Revocation is final and cancels waiting deliveries, so nothing signs with
	// this secret again. Both columns are NOT NULL.
	result, err := s.db.NewUpdate().Model((*models.ExternalWebhookSubscription)(nil)).Set("revoked_at = ?", s.now()).
		Set("secret_encrypted = ?", []byte{}).Set("secret_hash = ''").
		Where("id = ? AND installation_id = ? AND revoked_at IS NULL", subscriptionID, installationID).Exec(ctx)
	if err != nil {
		return err
	}
	rows, _ := result.RowsAffected()
	if rows != 1 {
		return ErrInvalidSubscription
	}
	return nil
}

func (s *Service) ListDeliveries(ctx context.Context, installationID string, limit int) ([]models.ExternalWebhookDelivery, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	var subscriptions []models.ExternalWebhookSubscription
	if err := s.db.NewSelect().Model(&subscriptions).Where("installation_id = ?", strings.TrimSpace(installationID)).Scan(ctx); err != nil {
		return nil, err
	}
	subscriptions, err := authorizedSubscriptions(ctx, s.db, subscriptions)
	if err != nil || len(subscriptions) == 0 {
		return nil, err
	}
	ids := make([]string, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		ids = append(ids, subscription.ID)
	}
	var deliveries []models.ExternalWebhookDelivery
	err = s.db.NewSelect().Model(&deliveries).
		Where("subscription_id IN (?)", bun.List(ids)).
		Order("created_at DESC").Limit(int64(limit)).Scan(ctx)
	return deliveries, err
}

func authorizedSubscriptions(ctx context.Context, db bun.IDB, subscriptions []models.ExternalWebhookSubscription) ([]models.ExternalWebhookSubscription, error) {
	authorized := make([]models.ExternalWebhookSubscription, 0, len(subscriptions))
	for _, subscription := range subscriptions {
		allowed, err := subscriptionGrantAllowed(ctx, db, subscription.InstallationID, subscription.WorkspaceID)
		if err != nil {
			return nil, err
		}
		if allowed {
			authorized = append(authorized, subscription)
		}
	}
	return authorized, nil
}

func EnqueueEvent(ctx context.Context, db bun.IDB, event models.PublicationLifecycleEvent) error {
	var subscriptions []models.ExternalWebhookSubscription
	if err := db.NewSelect().Model(&subscriptions).
		Where("external_webhook_subscription.workspace_id = ?", event.WorkspaceID).
		Where("external_webhook_subscription.revoked_at IS NULL").
		Scan(ctx); err != nil {
		return err
	}
	metadata := json.RawMessage(event.MetadataJSON)
	if !json.Valid(metadata) {
		metadata = json.RawMessage(`{}`)
	}
	payload, err := json.Marshal(map[string]any{
		"id": event.ID, "type": event.Type, "created_at": event.CreatedAt.UTC().Format(time.RFC3339Nano),
		"workspace_id": event.WorkspaceID, "publication_id": event.PublicationID, "rendition_id": event.RenditionID,
		"status": event.Status, "message": event.Message, "metadata": metadata,
	})
	if err != nil {
		return err
	}
	for _, subscription := range subscriptions {
		allowed, allowErr := subscriptionGrantAllowed(ctx, db, subscription.InstallationID, subscription.WorkspaceID)
		if allowErr != nil {
			return allowErr
		}
		if !allowed {
			continue
		}
		if !eventSubscribed(subscription.EventTypes, event.Type) {
			continue
		}
		visible, err := externalapps.SeesEvent(ctx, db, subscription.InstallationID, event.PublicationID, event.RenditionID)
		if err != nil {
			return err
		}
		if !visible {
			continue
		}
		now := event.CreatedAt
		if now.IsZero() {
			now = time.Now().UTC()
		}
		delivery := models.ExternalWebhookDelivery{ID: uuid.NewString(), SubscriptionID: subscription.ID, EventID: event.ID, EventType: event.Type, PayloadJSON: string(payload), Status: StatusPending, CreatedAt: now, UpdatedAt: now}
		result, insertErr := db.NewInsert().Model(&delivery).On("CONFLICT (subscription_id, event_id) DO NOTHING").Exec(ctx)
		if insertErr != nil {
			return insertErr
		}
		rows, _ := result.RowsAffected()
		if rows == 0 {
			continue
		}
		jobPayload, _ := json.Marshal(deliveryPayload{DeliveryID: delivery.ID})
		if _, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{
			Type: jobregistry.TypeExternalWebhookDelivery, Payload: string(jobPayload), RunAt: now,
			Identity: jobregistry.Identity{ScopeID: delivery.ID, DedupeKey: "external-webhook:" + delivery.ID},
		}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) HandleJob(ctx context.Context, payload string) error {
	var requested deliveryPayload
	if json.Unmarshal([]byte(payload), &requested) != nil || strings.TrimSpace(requested.DeliveryID) == "" {
		return ErrInvalidSubscription
	}
	var delivery models.ExternalWebhookDelivery
	if err := s.db.NewSelect().Model(&delivery).Where("id = ?", requested.DeliveryID).Scan(ctx); err != nil {
		return err
	}
	var subscription models.ExternalWebhookSubscription
	if err := s.db.NewSelect().Model(&subscription).
		Where("external_webhook_subscription.id = ?", delivery.SubscriptionID).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	}
	deliverable, err := s.deliverable(ctx, subscription, delivery)
	if err != nil {
		return err
	}
	if !deliverable {
		return s.cancelDelivery(ctx, delivery.ID)
	}
	secret, err := s.encryptor.Decrypt(subscription.SecretEncrypted)
	if err != nil {
		return err
	}
	timestamp := s.now().UTC().Format(time.RFC3339Nano)
	signature := Signature(secret, timestamp, delivery.PayloadJSON)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, subscription.URL, bytes.NewBufferString(delivery.PayloadJSON))
	if err != nil {
		safeErr := netguard.SanitizeError(err)
		s.recordFailure(ctx, delivery.ID, 0, safeErr.Error())
		return safeErr
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "OpenPost-Webhooks/1.0")
	req.Header.Set("X-OpenPost-Delivery", delivery.ID)
	req.Header.Set("X-OpenPost-Event", delivery.EventType)
	req.Header.Set("X-OpenPost-Timestamp", timestamp)
	req.Header.Set("X-OpenPost-Signature", "v1="+signature)
	response, err := s.httpClient.Do(req)
	if err != nil {
		safeErr := netguard.SanitizeError(err)
		s.recordFailure(ctx, delivery.ID, 0, safeErr.Error())
		return safeErr
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64*1024))
	if statusErr := webhookStatusError(response.StatusCode); statusErr != nil {
		s.recordFailure(ctx, delivery.ID, response.StatusCode, statusErr.Error())
		return statusErr
	}
	now := s.now()
	_, err = s.db.NewUpdate().Model((*models.ExternalWebhookDelivery)(nil)).Set("status = ?", StatusDelivered).Set("attempt_count = attempt_count + 1").Set("response_status = ?", response.StatusCode).Set("last_error = ''").Set("delivered_at = ?", now).Set("updated_at = ?", now).Where("id = ?", delivery.ID).Exec(ctx)
	return err
}

func webhookStatusError(statusCode int) error {
	if statusCode >= 300 && statusCode < 400 {
		return fmt.Errorf("webhook address redirects (HTTP %d); use the final address", statusCode)
	}
	if statusCode < 200 || statusCode >= 300 {
		return fmt.Errorf("webhook returned HTTP %d", statusCode)
	}
	return nil
}

func (s *Service) cancelDelivery(ctx context.Context, deliveryID string) error {
	_, err := s.db.NewUpdate().Model((*models.ExternalWebhookDelivery)(nil)).
		Set("status = ?", StatusCancelled).
		Set("last_error = ?", "authorization revoked").
		Set("updated_at = ?", s.now()).
		Where("id = ? AND status = ?", deliveryID, StatusPending).
		Exec(ctx)
	return err
}

func subscriptionGrantAllowed(ctx context.Context, db bun.IDB, installationID, workspaceID string) (bool, error) {
	var installation models.ExternalAppInstallation
	if err := db.NewSelect().Model(&installation).
		Where("id = ? AND revoked_at IS NULL", strings.TrimSpace(installationID)).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, err
	}
	if !slices.Contains(strings.Fields(installation.Scopes), "events:subscribe") {
		return false, nil
	}
	return delegatedaccess.WorkspaceAllowed(ctx, db, installation.ID, installation.SponsorUserID, workspaceID)
}

// deliverable reports whether the subscription may still receive a recorded
// event: everything that allowed it when it was recorded is checked again.
func (s *Service) deliverable(ctx context.Context, subscription models.ExternalWebhookSubscription, delivery models.ExternalWebhookDelivery) (bool, error) {
	if !subscription.RevokedAt.IsZero() {
		return false, nil
	}
	allowed, err := subscriptionGrantAllowed(ctx, s.db, subscription.InstallationID, subscription.WorkspaceID)
	if err != nil || !allowed {
		return false, err
	}
	var about struct {
		PublicationID string `json:"publication_id"`
		RenditionID   string `json:"rendition_id"`
	}
	if err := json.Unmarshal([]byte(delivery.PayloadJSON), &about); err != nil {
		return false, err
	}
	return externalapps.SeesEvent(ctx, s.db, subscription.InstallationID, about.PublicationID, about.RenditionID)
}

func (s *Service) recordFailure(ctx context.Context, deliveryID string, status int, message string) {
	_, _ = s.db.NewUpdate().Model((*models.ExternalWebhookDelivery)(nil)).Set("status = ?", StatusFailed).Set("attempt_count = attempt_count + 1").Set("response_status = ?", status).Set("last_error = ?", message).Set("updated_at = ?", s.now()).Where("id = ?", deliveryID).Exec(ctx)
}

func Signature(secret, timestamp, payload string) string {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write([]byte(timestamp + "." + payload))
	return hex.EncodeToString(mac.Sum(nil))
}

func webhookSecret() (string, error) {
	value := make([]byte, 32)
	if _, err := rand.Read(value); err != nil {
		return "", err
	}
	return "op_webhook_" + base64.RawURLEncoding.EncodeToString(value), nil
}

func hash(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func eventSubscribed(scope, eventType string) bool {
	events := strings.Fields(scope)
	return slices.Contains(events, "*") || slices.Contains(events, strings.TrimSpace(eventType))
}

func uniqueSorted(values []string) []string {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			set[value] = struct{}{}
		}
	}
	out := make([]string, 0, len(set))
	for value := range set {
		out = append(out, value)
	}
	slices.Sort(out)
	return out
}
