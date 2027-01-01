// Package accountprovisioning creates ready-to-use accounts on behalf of an
// instance operator, bypassing registration policy such as the waitlist.
package accountprovisioning

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/emailproof"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/workspaceprovisioning"
	"github.com/openpost/backend/internal/usernames"
	"github.com/uptrace/bun"
)

var (
	ErrEmailRequired      = errors.New("email is required")
	ErrEmailExists        = errors.New("email already registered")
	ErrUsernameExists     = errors.New("username already registered")
	ErrUnknownPlan        = errors.New("unknown plan; valid plans: founder, team, agency")
	ErrInvalidTimezone    = errors.New("unknown timezone")
	errWorkspaceNameLimit = errors.New("workspace name is too long")
)

// InputError marks a validation failure the caller can correct.
type InputError struct{ Err error }

func (e InputError) Error() string { return e.Err.Error() }
func (e InputError) Unwrap() error { return e.Err }

// IsInputError reports whether err is a correctable validation failure.
func IsInputError(err error) bool {
	var target InputError
	return errors.As(err, &target)
}

const maxWorkspaceNameLength = 100

type Input struct {
	Email         string
	Password      string
	DisplayName   string
	PlanID        string
	WorkspaceName string
	Timezone      string
}

type Result struct {
	UserID         string `json:"user_id"`
	Email          string `json:"email"`
	OrganizationID string `json:"organization_id,omitempty"`
	WorkspaceID    string `json:"workspace_id,omitempty"`
	PlanID         string `json:"plan_id,omitempty"`
}

// Provision creates a verified user and, when a plan is given, a personal
// organization and workspace with an administrator-managed subscription, in one
// transaction. Legal acceptance stays unset so the person accepts the Terms on
// first sign-in.
func Provision(ctx context.Context, db *bun.DB, hasher *auth.Service, input Input, now time.Time) (Result, error) {
	normalized, err := normalizeInput(input)
	if err != nil {
		return Result{}, err
	}
	email, planID, timezone := normalized.Email, normalized.PlanID, normalized.Timezone
	displayName, workspaceName := normalized.DisplayName, normalized.WorkspaceName
	passwordHash, err := hasher.HashPassword(input.Password)
	if err != nil {
		return Result{}, err
	}

	now = now.UTC()
	userID := uuid.NewString()
	user := &models.User{
		ID:           userID,
		Username:     usernames.Candidate(usernames.Suggest(displayName, email), userID, 1),
		DisplayName:  displayName,
		PasswordHash: passwordHash,
		CreatedAt:    now,
	}
	emailproof.ByOperator(email, now).Apply(user)
	result := Result{UserID: userID, Email: email}

	err = db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		if exists, err := tx.NewSelect().Model((*models.User)(nil)).Where("email = ?", email).Exists(txCtx); err != nil {
			return err
		} else if exists {
			return ErrEmailExists
		}
		if exists, err := tx.NewSelect().Model((*models.User)(nil)).Where("username = ?", user.Username).Exists(txCtx); err != nil {
			return err
		} else if exists {
			return ErrUsernameExists
		}
		if _, err := tx.NewInsert().Model(user).Exec(txCtx); err != nil {
			return err
		}
		if planID == "" {
			return nil
		}
		organizationID := uuid.NewString()
		workspace := models.Workspace{
			ID: uuid.NewString(), OrganizationID: organizationID, Name: workspaceName,
			Timezone: timezone, WeekStart: 1, CreatedAt: now,
		}
		if err := workspaceprovisioning.Create(txCtx, tx, workspaceprovisioning.Boundary{
			Organization:       &models.Organization{ID: organizationID, Name: workspaceName, CreatedByID: userID, CreatedAt: now, UpdatedAt: now},
			OrganizationMember: &models.OrganizationMember{OrganizationID: organizationID, UserID: userID, Role: models.OrganizationRoleOwner, CreatedAt: now},
			Workspace:          &workspace,
			WorkspaceMember:    &models.WorkspaceMember{WorkspaceID: workspace.ID, UserID: userID, Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive, CreatedAt: now, UpdatedAt: now},
		}); err != nil {
			return err
		}
		if err := billing.UpsertAdminSubscription(txCtx, tx, organizationID, planID, now); err != nil {
			return fmt.Errorf("assign plan: %w", err)
		}
		result.OrganizationID, result.WorkspaceID, result.PlanID = organizationID, workspace.ID, planID
		return nil
	})
	if err != nil {
		return Result{}, err
	}
	return result, nil
}

// normalizeInput trims and checks the input before anything is written. Its
// errors are InputErrors, which callers report as the person's mistake.
func normalizeInput(input Input) (Input, error) {
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if email == "" {
		return Input{}, InputError{ErrEmailRequired}
	}
	if err := auth.ValidateNewPassword(input.Password); err != nil {
		return Input{}, InputError{err}
	}
	planID := strings.ToLower(strings.TrimSpace(input.PlanID))
	if planID != "" {
		if _, ok := billing.GetPlanConfig(planID); !ok {
			return Input{}, InputError{ErrUnknownPlan}
		}
	}
	timezone := strings.TrimSpace(input.Timezone)
	if timezone == "" {
		timezone = "UTC"
	}
	if _, err := time.LoadLocation(timezone); err != nil {
		return Input{}, InputError{ErrInvalidTimezone}
	}
	displayName := strings.TrimSpace(input.DisplayName)
	workspaceName := strings.TrimSpace(input.WorkspaceName)
	if workspaceName == "" {
		workspaceName = defaultWorkspaceName(displayName, email)
	}
	if len([]rune(workspaceName)) > maxWorkspaceNameLength {
		return Input{}, InputError{errWorkspaceNameLimit}
	}
	return Input{Email: email, Password: input.Password, PlanID: planID, Timezone: timezone, DisplayName: displayName, WorkspaceName: workspaceName}, nil
}

func defaultWorkspaceName(displayName, email string) string {
	if displayName != "" {
		return displayName
	}
	if _, domain, ok := strings.Cut(email, "@"); ok && domain != "" {
		return domain
	}
	return email
}
