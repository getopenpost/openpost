package billing

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/PaddleHQ/paddle-go-sdk/v5/pkg/paddleerr"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

var (
	ErrOwnerUnavailable = errors.New("Paddle billing is unavailable")
	ErrOwnerStale       = errors.New("Billing details changed or this action is unavailable. Refresh before continuing.")
	ErrOwnerInput       = errors.New("Check the billing request and audit reason.")
	ErrOwnerConflict    = errors.New("That coupon code is already in use.")
	ErrOwnerSession     = errors.New("Sign in again before changing billing.")
	ErrOwnerPending     = errors.New("Pending confirmation. Refresh to check Paddle before making another change.")
	ErrOwnerRefused     = errors.New("Paddle declined this request. Check the subscription or coupon in Paddle.")
)

type OwnerConfirmation struct {
	ID          string `json:"operation_id" format:"uuid"`
	Environment string `json:"environment" enum:"sandbox,production"`
	Reason      string `json:"reason" minLength:"1" maxLength:"500"`
}

type ownerOperation struct {
	bun.BaseModel  `bun:"table:owner_billing_operations"`
	ID             string
	ActorUserID    string
	OrganizationID string
	Environment    string
	Action         string
	Target         string
	ProviderID     string
	Reason         string
	BeforeState    json.RawMessage
	Effect         json.RawMessage
	Status         string
}

func (s *Service) ownerEnvironment() (string, error) {
	if s == nil || s.db == nil || s.ensureAPI() != nil {
		return "", ErrOwnerUnavailable
	}
	env := strings.ToLower(strings.TrimSpace(s.paddle.Environment))
	if env != "production" && env != "sandbox" {
		return "", ErrOwnerUnavailable
	}
	return env, nil
}

func (s *Service) authorizeOwnerWrite(ctx context.Context, actor, session string, confirm OwnerConfirmation) error {
	env, err := s.ownerEnvironment()
	if err != nil {
		return err
	}
	if env != confirm.Environment {
		return ErrOwnerStale
	}
	id, err := uuid.Parse(confirm.ID)
	if err != nil || id == uuid.Nil || id.String() != confirm.ID || strings.TrimSpace(confirm.Reason) == "" || len([]rune(confirm.Reason)) > 500 {
		return ErrOwnerInput
	}
	now := s.now()
	ok, err := s.db.NewSelect().Model((*models.UserSession)(nil)).Where("id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ? AND created_at BETWEEN ? AND ?", session, actor, now, now.Add(-15*time.Minute), now).Exists(ctx)
	if err != nil || !ok || actor == "" || session == "" {
		return ErrOwnerSession
	}
	return nil
}

func (s *Service) beginOwnerWrite(ctx context.Context, actor, session, org, action, target, providerID string, confirm OwnerConfirmation, before, effect any) error {
	// Paddle reads can take several seconds. A session can expire or be
	// revoked during that time, before the audited write is admitted.
	if err := s.authorizeOwnerWrite(ctx, actor, session, confirm); err != nil {
		return err
	}
	previous, err := json.Marshal(before)
	if err != nil {
		return err
	}
	requested, err := json.Marshal(effect)
	if err != nil {
		return err
	}
	op := ownerOperation{
		ID: confirm.ID, ActorUserID: actor, OrganizationID: org, Environment: confirm.Environment,
		Action: action, Target: target, ProviderID: providerID, Reason: strings.TrimSpace(confirm.Reason),
		BeforeState: previous, Effect: requested, Status: "pending",
	}
	result, err := s.db.NewInsert().Model(&op).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		pending, queryErr := s.db.NewSelect().Model((*ownerOperation)(nil)).
			Where("environment = ? AND target = ? AND status = 'pending'", op.Environment, target).Exists(ctx)
		if queryErr != nil || pending {
			return ErrOwnerPending
		}
		// An operation ID can only be used once, including after a refusal.
		return ErrOwnerStale
	}
	return nil
}

// Only a definitive rejection releases the pending fence. A successful GET
// can also settle a lost response, without ever replaying a provider write.
func (s *Service) finishOwnerWrite(ctx context.Context, id, providerID string, confirmed bool, providerErr error) error {
	status := "confirmed"
	var result error
	if !confirmed {
		var refusal *paddleerr.Error
		if !errors.As(providerErr, &refusal) || refusal.Status < 400 || refusal.Status >= 500 || refusal.Status == 408 {
			return ErrOwnerPending
		}
		status = "failed"
		result = ErrOwnerRefused
		if refusal.Code == "discount_code_conflict" {
			result = ErrOwnerConflict
		}
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_, err := s.db.NewUpdate().Model((*ownerOperation)(nil)).Set("status = ?, provider_id = ?, updated_at = now()", status, providerID).Where("id = ? AND status = 'pending'", id).Exec(ctx)
	if err != nil {
		return ErrOwnerPending
	}
	return result
}

func (s *Service) pendingOwnerWrites(ctx context.Context, env, org string) ([]ownerOperation, error) {
	var ops []ownerOperation
	err := s.db.NewSelect().Model(&ops).Where("environment = ? AND organization_id = ? AND status = 'pending'", env, org).Scan(ctx)
	return ops, err
}
