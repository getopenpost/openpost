package providerreadiness

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/uptrace/bun"
)

var ErrLedgerFactNotFound = errors.New("provider readiness ledger fact not found")

type Ledger interface {
	LatestApprovalReview(context.Context, Subject) (*ApprovalReview, error)
	ApprovalReviewByID(context.Context, string) (*ApprovalReview, error)
	LatestCertification(context.Context, Subject, EvidenceKind, string) (*CertificationEvidence, error)
	EffectiveRuntimeControl(context.Context, Subject, time.Time) (RuntimeControl, error)
	AppendApprovalReview(context.Context, ApprovalReview) error
	AppendCertification(context.Context, string, CertificationEvidence) error
	AppendRuntimeControl(context.Context, RuntimeControlEvent) error
}

// AuthorizationSource resolves the canonical grant or bot installation for an
// account. It is intentionally separate from Ledger so pure evaluation tests
// can use a fact-only ledger while runtime callers share one authorization
// boundary.
type AuthorizationSource interface {
	AuthorizationForAccount(context.Context, models.SocialAccount, time.Time) (AuthorizationEvidence, error)
}

type Repository struct {
	db bun.IDB
}

func NewRepository(db bun.IDB) *Repository {
	return &Repository{db: db}
}

func (r *Repository) AuthorizationForAccount(
	ctx context.Context,
	account models.SocialAccount,
	now time.Time,
) (AuthorizationEvidence, error) {
	if r == nil || r.db == nil {
		return AuthorizationEvidence{}, errors.New("provider readiness repository is unavailable")
	}
	if account.PublishingConnectionID != "" {
		return r.publishingAuthorization(ctx, account)
	}
	if account.Platform == capabilities.ProviderTelegram {
		return r.telegramAuthorization(ctx, account, now)
	}
	authorizations, err := r.OAuthAuthorizations(ctx, []models.SocialAccount{account}, now)
	return authorizations[account.ID], err
}

// OAuthAuthorizations reads the grants of many accounts at once. It leaves out
// accounts that are authorized by a bot installation or a publishing
// connection instead.
func (r *Repository) OAuthAuthorizations(
	ctx context.Context,
	accounts []models.SocialAccount,
	now time.Time,
) (map[string]AuthorizationEvidence, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	grantIDs := []string{}
	oauthAccounts := make([]models.SocialAccount, 0, len(accounts))
	for _, account := range accounts {
		if account.PublishingConnectionID != "" || account.Platform == capabilities.ProviderTelegram {
			continue
		}
		oauthAccounts = append(oauthAccounts, account)
		if strings.TrimSpace(account.OAuthGrantID) != "" {
			grantIDs = append(grantIDs, account.OAuthGrantID)
		}
	}
	grants := map[string]*models.OAuthGrant{}
	if len(grantIDs) > 0 {
		var rows []models.OAuthGrant
		if err := r.db.NewSelect().Model(&rows).Where("id IN (?)", bun.List(grantIDs)).Scan(ctx); err != nil {
			return nil, fmt.Errorf("load provider authorizations: %w", err)
		}
		for i := range rows {
			grants[rows[i].ID] = &rows[i]
		}
	}
	authorizations := make(map[string]AuthorizationEvidence, len(oauthAccounts))
	for _, account := range oauthAccounts {
		// A grant counts only for the workspace, provider and server it was given for.
		grant := grants[account.OAuthGrantID]
		if grant != nil && (grant.WorkspaceID != account.WorkspaceID || grant.Provider != account.Platform || grant.InstanceURL != account.InstanceURL) {
			grant = nil
		}
		authorizations[account.ID] = AuthorizationForAccount(account, grant, now)
	}
	return authorizations, nil
}

// Telegram grants posting access to the installed bot, without a user OAuth grant.
func (r *Repository) telegramAuthorization(ctx context.Context, account models.SocialAccount, now time.Time) (AuthorizationEvidence, error) {
	denied := AuthorizationForAccount(account, nil, now)
	if !account.IsActive {
		return denied, nil
	}
	var connection models.TelegramConnection
	err := r.db.NewSelect().Model(&connection).
		Where("social_account_id = ?", account.ID).
		Where("workspace_id = ?", account.WorkspaceID).
		Where("chat_id = ?", account.AccountID).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return denied, nil
	}
	if err != nil {
		return AuthorizationEvidence{}, fmt.Errorf("load Telegram installation authorization: %w", err)
	}
	if connection.InstalledAt.IsZero() || connection.PermissionsVerifiedAt.IsZero() {
		return denied, nil
	}
	return AuthorizationEvidence{State: AuthorizationStateValid, ValidatedAt: connection.PermissionsVerifiedAt}, nil
}

func (r *Repository) LatestApprovalReview(ctx context.Context, subject Subject) (*ApprovalReview, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	var row models.ProviderApprovalReview
	err := r.db.NewSelect().Model(&row).
		Where("provider = ?", subject.Provider).
		Where("app_fingerprint = ?", subject.AppFingerprint).
		Where("provider_environment = ?", subject.ProviderEnvironment).
		Where("instance_fingerprint = ?", subject.InstanceFingerprint).
		OrderExpr("reviewed_at DESC, created_at DESC, id DESC").
		Limit(1).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrLedgerFactNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load provider approval review: %w", err)
	}
	return approvalReviewFromModel(row), nil
}

func (r *Repository) ApprovalReviewByID(ctx context.Context, id string) (*ApprovalReview, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	if !safeIDPattern.MatchString(strings.TrimSpace(id)) {
		return nil, errors.New("provider approval review ID is invalid")
	}
	var row models.ProviderApprovalReview
	err := r.db.NewSelect().Model(&row).Where("id = ?", strings.TrimSpace(id)).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrLedgerFactNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load provider approval review by ID: %w", err)
	}
	return approvalReviewFromModel(row), nil
}

func (r *Repository) LatestCertification(
	ctx context.Context,
	subject Subject,
	kind EvidenceKind,
	accountReferenceHash string,
) (*CertificationEvidence, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	var row models.ProviderCertificationRun
	query := r.db.NewSelect().Model(&row).
		Where("provider = ?", subject.Provider).
		Where("app_fingerprint = ?", subject.AppFingerprint).
		Where("deployment_environment = ?", subject.DeploymentEnvironment).
		Where("provider_environment = ?", subject.ProviderEnvironment).
		Where("instance_fingerprint = ?", subject.InstanceFingerprint).
		Where("account_kind = ?", subject.AccountKind).
		Where("output_profile = ?", subject.OutputProfile).
		Where("operation = ?", subject.Operation).
		Where("policy_mode = ?", subject.PolicyMode).
		Where("evidence_kind = ?", kind)
	if kind == EvidenceKindLive {
		if !digestPattern.MatchString(accountReferenceHash) {
			return nil, errors.New("live provider certification account reference is invalid")
		}
		query = query.Where("account_reference_hash = ?", accountReferenceHash)
	}
	err := query.
		OrderExpr("tested_at DESC, created_at DESC, id DESC").
		Limit(1).
		Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrLedgerFactNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("load provider certification: %w", err)
	}

	var checks []models.ProviderCertificationCheck
	if err := r.db.NewSelect().Model(&checks).
		Where("certification_run_id = ?", row.ID).
		OrderExpr("kind ASC, id ASC").
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load provider certification checks: %w", err)
	}
	return certificationFromModels(row, checks)
}

func (r *Repository) EffectiveRuntimeControl(ctx context.Context, subject Subject, now time.Time) (RuntimeControl, error) {
	if r == nil || r.db == nil {
		return RuntimeControl{}, errors.New("provider readiness repository is unavailable")
	}
	var rows []models.ProviderRuntimeControlEvent
	err := r.db.NewSelect().Model(&rows).
		Where("provider = ?", subject.Provider).
		Where("app_fingerprint = '' OR app_fingerprint = ?", subject.AppFingerprint).
		Where("deployment_environment = '' OR deployment_environment = ?", subject.DeploymentEnvironment).
		Where("provider_environment = '' OR provider_environment = ?", subject.ProviderEnvironment).
		Where("instance_fingerprint = '' OR instance_fingerprint = ?", subject.InstanceFingerprint).
		Where("account_kind = '' OR account_kind = ?", subject.AccountKind).
		Where("output_profile = '' OR output_profile = ?", subject.OutputProfile).
		Where("operation = '' OR operation = ?", subject.Operation).
		Where("policy_mode = '' OR policy_mode = ?", subject.PolicyMode).
		Where("starts_at <= ?", now).
		Where("expires_at IS NULL OR expires_at > ?", now).
		OrderExpr("created_at DESC, id DESC").
		Scan(ctx)
	if err != nil {
		return RuntimeControl{}, fmt.Errorf("load provider runtime controls: %w", err)
	}
	if len(rows) == 0 {
		return RuntimeControl{}, ErrLedgerFactNotFound
	}
	return reduceRuntimeControlEvents(rows)
}

func reduceRuntimeControlEvents(rows []models.ProviderRuntimeControlEvent) (RuntimeControl, error) {
	if len(rows) == 0 {
		return RuntimeControl{}, ErrLedgerFactNotFound
	}
	seenScopes := make(map[string]struct{}, len(rows))
	effective := RuntimeControl{State: RuntimeControlStateEnabled}
	found := false
	for _, row := range rows {
		key := runtimeControlScopeKey(row)
		if _, seen := seenScopes[key]; seen {
			continue
		}
		seenScopes[key] = struct{}{}
		found = true
		candidate := RuntimeControl{
			State:      RuntimeControlState(row.State),
			ReasonCode: row.ReasonCode,
			ExpiresAt:  row.ExpiresAt,
		}
		if runtimeControlSeverity(candidate.State) > runtimeControlSeverity(effective.State) {
			effective = candidate
		}
	}
	if !found {
		return RuntimeControl{}, ErrLedgerFactNotFound
	}
	return effective, nil
}

func runtimeControlMatchesSubject(row models.ProviderRuntimeControlEvent, subject Subject) bool {
	covers := func(scope, value string) bool { return scope == "" || scope == value }
	return row.Provider == subject.Provider &&
		covers(row.AppFingerprint, subject.AppFingerprint) &&
		covers(row.DeploymentEnvironment, string(subject.DeploymentEnvironment)) &&
		covers(row.ProviderEnvironment, string(subject.ProviderEnvironment)) &&
		covers(row.InstanceFingerprint, subject.InstanceFingerprint) &&
		covers(row.AccountKind, subject.AccountKind) &&
		covers(row.OutputProfile, subject.OutputProfile) &&
		covers(row.Operation, string(subject.Operation)) &&
		covers(row.PolicyMode, subject.PolicyMode)
}

type batchLedger interface {
	allLatestApprovalReviews(ctx context.Context) (map[string]*ApprovalReview, error)
	allActiveRuntimeControls(ctx context.Context, now time.Time) (map[string][]models.ProviderRuntimeControlEvent, error)
	allLatestCertifications(ctx context.Context) (map[string]certificationBatchEntry, error)
}

type certificationBatchEntry struct {
	value *CertificationEvidence
	err   error
}

type batchAuthorizationSource interface {
	OAuthAuthorizations(ctx context.Context, accounts []models.SocialAccount, now time.Time) (map[string]AuthorizationEvidence, error)
}

func (r *Repository) allLatestApprovalReviews(ctx context.Context) (map[string]*ApprovalReview, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	var rows []models.ProviderApprovalReview
	err := r.db.NewSelect().Model(&rows).
		DistinctOn("provider, app_fingerprint, provider_environment, instance_fingerprint").
		OrderExpr("provider, app_fingerprint, provider_environment, instance_fingerprint, reviewed_at DESC, created_at DESC, id DESC").
		Scan(ctx)
	if err != nil {
		return nil, fmt.Errorf("load provider approval reviews: %w", err)
	}
	out := make(map[string]*ApprovalReview, len(rows))
	for _, row := range rows {
		review := approvalReviewFromModel(row)
		key := approvalCacheKey(Subject{
			Provider:            row.Provider,
			AppFingerprint:      row.AppFingerprint,
			ProviderEnvironment: ProviderEnvironment(row.ProviderEnvironment),
			InstanceFingerprint: row.InstanceFingerprint,
		})
		out[key] = review
	}
	return out, nil
}

func (r *Repository) allActiveRuntimeControls(ctx context.Context, now time.Time) (map[string][]models.ProviderRuntimeControlEvent, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	var rows []models.ProviderRuntimeControlEvent
	err := r.db.NewSelect().Model(&rows).
		Where("starts_at <= ?", now).
		Where("expires_at IS NULL OR expires_at > ?", now).
		OrderExpr("created_at DESC, id DESC").
		Scan(ctx)
	if err != nil {
		return nil, fmt.Errorf("load provider runtime controls: %w", err)
	}
	byProvider := make(map[string][]models.ProviderRuntimeControlEvent)
	for _, row := range rows {
		byProvider[row.Provider] = append(byProvider[row.Provider], row)
	}
	return byProvider, nil
}

func (r *Repository) allLatestCertifications(ctx context.Context) (map[string]certificationBatchEntry, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("provider readiness repository is unavailable")
	}
	var rows []models.ProviderCertificationRun
	err := r.db.NewSelect().Model(&rows).
		DistinctOn("provider, app_fingerprint, deployment_environment, provider_environment, instance_fingerprint, account_kind, output_profile, operation, policy_mode, evidence_kind, CASE WHEN evidence_kind = 'live' THEN account_reference_hash ELSE '' END").
		OrderExpr("provider, app_fingerprint, deployment_environment, provider_environment, instance_fingerprint, account_kind, output_profile, operation, policy_mode, evidence_kind, CASE WHEN evidence_kind = 'live' THEN account_reference_hash ELSE '' END, tested_at DESC, created_at DESC, id DESC").
		Scan(ctx)
	if err != nil {
		return nil, fmt.Errorf("load provider certifications: %w", err)
	}
	out := make(map[string]certificationBatchEntry, len(rows))
	if len(rows) == 0 {
		return out, nil
	}
	runIDs := make([]string, len(rows))
	for i, row := range rows {
		runIDs[i] = row.ID
	}
	var checks []models.ProviderCertificationCheck
	if err := r.db.NewSelect().Model(&checks).
		Where("certification_run_id IN (?)", bun.List(runIDs)).
		OrderExpr("kind ASC, id ASC").
		Scan(ctx); err != nil {
		return nil, fmt.Errorf("load provider certification checks: %w", err)
	}
	checksByRun := make(map[string][]models.ProviderCertificationCheck, len(rows))
	for _, check := range checks {
		checksByRun[check.CertificationRunID] = append(checksByRun[check.CertificationRunID], check)
	}
	for _, row := range rows {
		subject := certificationSubject(row)
		accountRef := ""
		if EvidenceKind(row.EvidenceKind) == EvidenceKindLive {
			accountRef = row.AccountReferenceHash
		}
		key := subjectCacheKey(row.EvidenceKind, subject) + "\x1f" + accountRef
		evidence, convErr := certificationFromModels(row, checksByRun[row.ID])
		out[key] = certificationBatchEntry{value: evidence, err: convErr}
	}
	return out, nil
}

func (r *Repository) AppendApprovalReview(ctx context.Context, review ApprovalReview) error {
	if r == nil || r.db == nil {
		return errors.New("provider readiness repository is unavailable")
	}
	if err := validateApprovalReview(review); err != nil {
		return err
	}
	_, err := r.db.NewInsert().Model(&models.ProviderApprovalReview{
		ID:                  review.ID,
		Provider:            review.Provider,
		AppFingerprint:      review.AppFingerprint,
		ProviderEnvironment: string(review.ProviderEnvironment),
		InstanceFingerprint: review.InstanceFingerprint,
		ApprovalState:       string(review.Evidence.State),
		ApprovalTier:        review.Evidence.Tier,
		SourceURL:           review.Evidence.SourceURL,
		ReviewedAt:          review.Evidence.ReviewedAt,
		ExpiresAt:           review.Evidence.ExpiresAt,
		OperatorRef:         review.OperatorRef,
		CreatedAt:           review.CreatedAt,
	}).Exec(ctx)
	if err != nil {
		return fmt.Errorf("append provider approval review: %w", err)
	}
	return nil
}

func (r *Repository) AppendCertification(ctx context.Context, approvalReviewID string, evidence CertificationEvidence) error {
	if r == nil || r.db == nil {
		return errors.New("provider readiness repository is unavailable")
	}
	if !safeIDPattern.MatchString(approvalReviewID) {
		return errors.New("certification approval review ID is invalid")
	}
	if err := validateCertificationEvidenceRecord(evidence); err != nil {
		return err
	}

	requiredScopes, err := canonicalStringSetJSON(evidence.RequiredScopes)
	if err != nil {
		return err
	}
	grantedScopes, err := canonicalStringSetJSON(evidence.GrantedScopes)
	if err != nil {
		return err
	}
	row := certificationModel(approvalReviewID, evidence, requiredScopes, grantedScopes)
	return r.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var review models.ProviderApprovalReview
		if err := tx.NewSelect().Model(&review).Where("id = ?", approvalReviewID).Scan(txCtx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrLedgerFactNotFound
			}
			return fmt.Errorf("load provider certification approval review: %w", err)
		}
		if err := validateCertificationApprovalReview(review, evidence); err != nil {
			return err
		}
		if _, err := tx.NewInsert().Model(&row).Exec(txCtx); err != nil {
			return fmt.Errorf("append provider certification run: %w", err)
		}
		checks := certificationCheckModels(evidence)
		for index := range checks {
			if _, err := tx.NewInsert().Model(&checks[index]).Exec(txCtx); err != nil {
				return fmt.Errorf("append provider certification check %s: %w", checks[index].Kind, err)
			}
		}
		return nil
	})
}

func validateCertificationApprovalReview(
	review models.ProviderApprovalReview,
	evidence CertificationEvidence,
) error {
	if review.Provider != evidence.Subject.Provider ||
		review.AppFingerprint != evidence.Subject.AppFingerprint ||
		review.ProviderEnvironment != string(evidence.Subject.ProviderEnvironment) ||
		review.InstanceFingerprint != evidence.Subject.InstanceFingerprint ||
		review.ApprovalState != string(evidence.ApprovalStateAtTest) ||
		review.ApprovalTier != evidence.ApprovalTierAtTest {
		return errors.New("provider certification approval review does not match the evidence subject")
	}
	if evidence.TestedAt.Before(review.ReviewedAt) || !evidence.TestedAt.Before(review.ExpiresAt) ||
		evidence.ExpiresAt.After(review.ExpiresAt) {
		return errors.New("provider certification evidence is outside the approval review window")
	}
	return nil
}

func (r *Repository) AppendRuntimeControl(ctx context.Context, event RuntimeControlEvent) error {
	if r == nil || r.db == nil {
		return errors.New("provider readiness repository is unavailable")
	}
	if err := validateRuntimeControlEvent(event); err != nil {
		return err
	}
	_, err := r.db.NewInsert().Model(&models.ProviderRuntimeControlEvent{
		ID:                    event.ID,
		Provider:              event.Selector.Provider,
		AppFingerprint:        event.Selector.AppFingerprint,
		DeploymentEnvironment: string(event.Selector.DeploymentEnvironment),
		ProviderEnvironment:   string(event.Selector.ProviderEnvironment),
		InstanceFingerprint:   event.Selector.InstanceFingerprint,
		AccountKind:           event.Selector.AccountKind,
		OutputProfile:         event.Selector.OutputProfile,
		Operation:             string(event.Selector.Operation),
		PolicyMode:            event.Selector.PolicyMode,
		State:                 string(event.Control.State),
		ReasonCode:            event.Control.ReasonCode,
		StartsAt:              event.StartsAt,
		ExpiresAt:             event.Control.ExpiresAt,
		OperatorRef:           event.OperatorRef,
		CreatedAt:             event.CreatedAt,
	}).Exec(ctx)
	if err != nil {
		return fmt.Errorf("append provider runtime control: %w", err)
	}
	return nil
}

func SubjectDigest(subject Subject) (string, error) {
	if !validSubject(subject) {
		return "", errors.New("provider readiness subject is invalid")
	}
	values := []string{
		subject.Provider,
		subject.AppFingerprint,
		string(subject.DeploymentEnvironment),
		string(subject.ProviderEnvironment),
		subject.InstanceFingerprint,
		subject.AccountKind,
		subject.OutputProfile,
		string(subject.Operation),
		subject.PolicyMode,
	}
	encoded, err := json.Marshal(values)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(encoded)
	return "sha256:" + hex.EncodeToString(sum[:]), nil
}

func approvalReviewFromModel(row models.ProviderApprovalReview) *ApprovalReview {
	return &ApprovalReview{
		ID:                  row.ID,
		Provider:            row.Provider,
		AppFingerprint:      row.AppFingerprint,
		ProviderEnvironment: ProviderEnvironment(row.ProviderEnvironment),
		InstanceFingerprint: row.InstanceFingerprint,
		Evidence: ApprovalEvidence{
			State:      ApprovalState(row.ApprovalState),
			Tier:       row.ApprovalTier,
			SourceURL:  row.SourceURL,
			ReviewedAt: row.ReviewedAt,
			ExpiresAt:  row.ExpiresAt,
		},
		OperatorRef: row.OperatorRef,
		CreatedAt:   row.CreatedAt,
	}
}

func certificationFromModels(row models.ProviderCertificationRun, checks []models.ProviderCertificationCheck) (*CertificationEvidence, error) {
	subject := certificationSubject(row)
	digest, err := SubjectDigest(subject)
	if err != nil || digest != row.SubjectDigest {
		return nil, errors.New("provider certification subject digest is invalid")
	}
	var requiredScopes, grantedScopes []string
	if err := json.Unmarshal([]byte(row.RequiredScopesJSON), &requiredScopes); err != nil {
		return nil, fmt.Errorf("decode provider certification required scopes: %w", err)
	}
	if err := json.Unmarshal([]byte(row.GrantedScopesJSON), &grantedScopes); err != nil {
		return nil, fmt.Errorf("decode provider certification granted scopes: %w", err)
	}
	results := make([]CheckResult, 0, len(checks))
	for _, check := range checks {
		results = append(results, CheckResult{
			Kind:                CheckKind(check.Kind),
			Outcome:             CheckOutcome(check.Outcome),
			ErrorClass:          check.ErrorClass,
			NotApplicableReason: check.NotApplicableReason,
			ExternalRefHash:     check.ExternalReferenceHash,
			CompletedAt:         check.CompletedAt,
		})
	}
	return &CertificationEvidence{
		ID:                   row.ID,
		Kind:                 EvidenceKind(row.EvidenceKind),
		Subject:              subject,
		AccountReferenceHash: row.AccountReferenceHash,
		TestedRevision:       row.TestedRevision,
		ContractDigest:       row.ContractDigest,
		TestedAt:             row.TestedAt,
		ExpiresAt:            row.ExpiresAt,
		ApprovalStateAtTest:  ApprovalState(row.ApprovalStateAtTest),
		ApprovalTierAtTest:   row.ApprovalTierAtTest,
		RequiredScopes:       requiredScopes,
		GrantedScopes:        grantedScopes,
		Checks:               results,
		OperatorRef:          row.OperatorRef,
	}, nil
}

func certificationSubject(row models.ProviderCertificationRun) Subject {
	return Subject{
		Provider:              row.Provider,
		AppFingerprint:        row.AppFingerprint,
		DeploymentEnvironment: DeploymentEnvironment(row.DeploymentEnvironment),
		ProviderEnvironment:   ProviderEnvironment(row.ProviderEnvironment),
		InstanceFingerprint:   row.InstanceFingerprint,
		AccountKind:           row.AccountKind,
		OutputProfile:         row.OutputProfile,
		Operation:             Operation(row.Operation),
		PolicyMode:            row.PolicyMode,
	}
}

func certificationModel(approvalReviewID string, evidence CertificationEvidence, requiredScopes, grantedScopes string) models.ProviderCertificationRun {
	digest, _ := SubjectDigest(evidence.Subject)
	return models.ProviderCertificationRun{
		ID:                    evidence.ID,
		ApprovalReviewID:      approvalReviewID,
		EvidenceKind:          string(evidence.Kind),
		SubjectDigest:         digest,
		Provider:              evidence.Subject.Provider,
		AppFingerprint:        evidence.Subject.AppFingerprint,
		DeploymentEnvironment: string(evidence.Subject.DeploymentEnvironment),
		ProviderEnvironment:   string(evidence.Subject.ProviderEnvironment),
		InstanceFingerprint:   evidence.Subject.InstanceFingerprint,
		AccountKind:           evidence.Subject.AccountKind,
		AccountReferenceHash:  evidence.AccountReferenceHash,
		OutputProfile:         evidence.Subject.OutputProfile,
		Operation:             string(evidence.Subject.Operation),
		PolicyMode:            evidence.Subject.PolicyMode,
		TestedRevision:        evidence.TestedRevision,
		ContractDigest:        evidence.ContractDigest,
		ApprovalStateAtTest:   string(evidence.ApprovalStateAtTest),
		ApprovalTierAtTest:    evidence.ApprovalTierAtTest,
		RequiredScopesJSON:    requiredScopes,
		GrantedScopesJSON:     grantedScopes,
		OperatorRef:           evidence.OperatorRef,
		TestedAt:              evidence.TestedAt,
		ExpiresAt:             evidence.ExpiresAt,
		CreatedAt:             time.Now().UTC(),
	}
}

func certificationCheckModels(evidence CertificationEvidence) []models.ProviderCertificationCheck {
	rows := make([]models.ProviderCertificationCheck, 0, len(evidence.Checks))
	for _, check := range evidence.Checks {
		rows = append(rows, models.ProviderCertificationCheck{
			ID:                    uuid.NewString(),
			CertificationRunID:    evidence.ID,
			Kind:                  string(check.Kind),
			Outcome:               string(check.Outcome),
			ErrorClass:            check.ErrorClass,
			NotApplicableReason:   check.NotApplicableReason,
			ExternalReferenceHash: check.ExternalRefHash,
			CompletedAt:           check.CompletedAt,
			CreatedAt:             time.Now().UTC(),
		})
	}
	return rows
}

func validateApprovalReview(review ApprovalReview) error {
	if !safeIDPattern.MatchString(review.ID) || !safeIDPattern.MatchString(review.OperatorRef) {
		return errors.New("provider approval review identifier is invalid")
	}
	if !providerPattern.MatchString(review.Provider) || !digestPattern.MatchString(review.AppFingerprint) ||
		!validProviderEnvironment(review.ProviderEnvironment) ||
		(review.InstanceFingerprint != "" && !digestPattern.MatchString(review.InstanceFingerprint)) {
		return errors.New("provider approval review subject is invalid")
	}
	if review.CreatedAt.IsZero() || review.CreatedAt.Before(review.Evidence.ReviewedAt) ||
		!validApprovalEvidence(review.Evidence, review.CreatedAt) || review.Evidence.SourceURL == "" || review.Evidence.Tier == "" {
		return errors.New("provider approval review evidence is invalid")
	}
	return nil
}

func validateCertificationEvidenceRecord(evidence CertificationEvidence) error {
	if !validCertificationEvidenceEnvelope(evidence) || !validCertificationEvidenceWindowAndScopes(evidence) {
		return errors.New("provider certification evidence is invalid")
	}
	seen := make(map[CheckKind]struct{}, len(evidence.Checks))
	for _, check := range evidence.Checks {
		if !validCheckResult(check) || check.CompletedAt.Before(evidence.TestedAt) || check.CompletedAt.After(evidence.ExpiresAt) {
			return errors.New("provider certification check is invalid")
		}
		if _, duplicate := seen[check.Kind]; duplicate {
			return errors.New("provider certification contains a duplicate check")
		}
		seen[check.Kind] = struct{}{}
	}
	return nil
}

func validCertificationEvidenceEnvelope(evidence CertificationEvidence) bool {
	validAccountReference := evidence.AccountReferenceHash == "" || digestPattern.MatchString(evidence.AccountReferenceHash)
	if evidence.Kind == EvidenceKindLive {
		validAccountReference = digestPattern.MatchString(evidence.AccountReferenceHash)
	}
	return validAccountReference && safeIDPattern.MatchString(evidence.ID) &&
		safeIDPattern.MatchString(evidence.OperatorRef) &&
		(evidence.Kind == EvidenceKindLocal || evidence.Kind == EvidenceKindLive) &&
		validSubject(evidence.Subject) &&
		gitRevisionPattern.MatchString(evidence.TestedRevision) &&
		digestPattern.MatchString(evidence.ContractDigest) &&
		validApprovalState(evidence.ApprovalStateAtTest) &&
		evidence.ApprovalTierAtTest != "" &&
		validOptionalSafeCode(evidence.ApprovalTierAtTest)
}

func validCertificationEvidenceWindowAndScopes(evidence CertificationEvidence) bool {
	return !evidence.TestedAt.IsZero() &&
		!evidence.ExpiresAt.IsZero() &&
		evidence.ExpiresAt.After(evidence.TestedAt) &&
		validUniqueScopes(evidence.RequiredScopes) &&
		validUniqueScopes(evidence.GrantedScopes) &&
		containsAll(evidence.GrantedScopes, evidence.RequiredScopes)
}

func validateRuntimeControlEvent(event RuntimeControlEvent) error {
	if !validRuntimeControlSelector(event.Selector) || !validRuntimeControlEnvelope(event) {
		return errors.New("provider runtime control event is invalid")
	}
	return nil
}

func validRuntimeControlSelector(selector RuntimeControlSelector) bool {
	return providerPattern.MatchString(selector.Provider) &&
		(selector.AppFingerprint == "" || digestPattern.MatchString(selector.AppFingerprint)) &&
		(selector.InstanceFingerprint == "" || digestPattern.MatchString(selector.InstanceFingerprint)) &&
		(selector.DeploymentEnvironment == "" || validDeploymentEnvironment(selector.DeploymentEnvironment)) &&
		(selector.ProviderEnvironment == "" || validProviderEnvironment(selector.ProviderEnvironment)) &&
		(selector.Operation == "" || validOperation(selector.Operation)) &&
		validOptionalSafeCode(selector.AccountKind) &&
		validOptionalSafeCode(selector.OutputProfile) &&
		validOptionalSafeCode(selector.PolicyMode)
}

func validRuntimeControlEnvelope(event RuntimeControlEvent) bool {
	return safeIDPattern.MatchString(event.ID) &&
		safeIDPattern.MatchString(event.OperatorRef) &&
		validRuntimeControlState(event.Control.State) &&
		event.Control.State != RuntimeControlStateUnknown &&
		providerPattern.MatchString(event.Control.ReasonCode) &&
		!event.StartsAt.IsZero() &&
		!event.CreatedAt.IsZero() &&
		(event.Control.ExpiresAt.IsZero() || event.Control.ExpiresAt.After(event.StartsAt))
}

func canonicalStringSetJSON(values []string) (string, error) {
	copyValues := append([]string{}, values...)
	slices.Sort(copyValues)
	encoded, err := json.Marshal(copyValues)
	if err != nil {
		return "", fmt.Errorf("encode provider certification scopes: %w", err)
	}
	return string(encoded), nil
}

func runtimeControlScopeKey(row models.ProviderRuntimeControlEvent) string {
	return strings.Join([]string{
		row.Provider,
		row.AppFingerprint,
		row.DeploymentEnvironment,
		row.ProviderEnvironment,
		row.InstanceFingerprint,
		row.AccountKind,
		row.OutputProfile,
		row.Operation,
		row.PolicyMode,
	}, "\x1f")
}

func runtimeControlSeverity(state RuntimeControlState) int {
	switch state {
	case RuntimeControlStateDisabled:
		return 3
	case RuntimeControlStateDegraded:
		return 2
	case RuntimeControlStateEnabled:
		return 1
	default:
		return 4
	}
}

func (r *Repository) publishingAuthorization(ctx context.Context, account models.SocialAccount) (AuthorizationEvidence, error) {
	reconnect := AuthorizationEvidence{State: AuthorizationStateReconnectRequired}
	if !account.IsActive || account.BackendAccountID == "" || account.ErrorMessage != "" || account.CapabilityCheckedAt.IsZero() {
		return reconnect, nil
	}
	var fingerprint string
	err := r.db.NewSelect().Table("publishing_connections").Column("server_key_fingerprint").
		Where("id = ? AND workspace_id = ? AND backend = ?", account.PublishingConnectionID, account.WorkspaceID, account.PublishingBackend).
		Where("instance_managed = ? AND (NOT instance_managed OR profile_id = ?)", account.InstanceManaged(), account.BackendProfileID).
		Where("(octet_length(credential_encrypted)>0 OR server_key_fingerprint <> '') AND revoked_at IS NULL").Scan(ctx, &fingerprint)
	if errors.Is(err, sql.ErrNoRows) {
		return reconnect, nil
	}
	if err != nil {
		return AuthorizationEvidence{}, fmt.Errorf("load publishing connection: %w", err)
	}
	return AuthorizationEvidence{State: AuthorizationStateValid, ValidatedAt: account.CapabilityCheckedAt, serverKeyFingerprint: fingerprint}, nil
}
