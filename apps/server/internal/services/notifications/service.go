package notifications

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/transactionalmail"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	JobTypeEmailDelivery             = jobregistry.TypeNotificationEmail
	TypePostPublished                = "post_published"
	TypePublishFailed                = "publish_failed"
	TypeAccountNeedsAttention        = "account_needs_attention"
	TypeNewEngagement                = "new_engagement"
	TypeNewMessage                   = "new_message"
	TypeReplyFailed                  = "reply_failed"
	TypeWorkspaceInvite              = "workspace_invite"
	TypeOwnershipTransfer            = "ownership_transfer"
	TypeSecurityAction               = "security_action"
	TypeAccessChanged                = "access_changed"
	TypeCriticalBilling              = "critical_billing"
	EmailDeliveryQueued              = "queued"
	EmailDeliveryCreated             = "created"
	EmailDeliveryUnavailable         = "unavailable"
	EmailDeliveryFailed              = "failed"
	EmailDeliverySent                = "sent"
	EmailDeliveryDelivered           = "delivered"
	EmailClassificationTransactional = "transactional"
	EmailClassificationRequired      = "required_notification"
	EmailClassificationDailyDigest   = "daily_digest"
	OwnershipTransferSemanticKind    = "organization_ownership_nomination"
	OwnershipTransferReviewAction    = "ownership_transfer.review"

	visibleWorkspaceNotifications = "(workspace_id = ? OR workspace_id IS NULL)"
)

var (
	ErrInvalidCursor          = errors.New("invalid notification cursor")
	ErrInvalidOutcome         = errors.New("invalid notification outcome")
	ErrInvalidPreferences     = errors.New("invalid notification preferences")
	ErrInvalidMute            = errors.New("invalid notification mute")
	ErrMuteWorkspaceAccess    = errors.New("notification mute workspace access denied")
	ErrMuteNotFound           = errors.New("notification mute not found")
	errWorkspaceScopeRequired = errors.New("notification workspace scope is required")
)

type EmailFrequency string

const (
	EmailFrequencyOff       EmailFrequency = "off"
	EmailFrequencyImmediate EmailFrequency = "immediate"
	EmailFrequencyDaily     EmailFrequency = "daily"
)

func (frequency EmailFrequency) valid() bool {
	return frequency == EmailFrequencyOff || frequency == EmailFrequencyImmediate || frequency == EmailFrequencyDaily
}

type ChannelPreference struct {
	InApp          bool           `json:"in_app"`
	EmailFrequency EmailFrequency `json:"email_frequency" enum:"off,immediate,daily"`
}

type Preferences map[string]ChannelPreference

func DefaultPreferences() Preferences {
	preferences := make(Preferences, len(topicCatalogue))
	for _, policy := range topicCatalogue {
		preferences[policy.definition.ID] = policy.definition.DefaultPreference
	}
	return preferences
}

type PreferenceSettings struct {
	Preferences      Preferences       `json:"preferences"`
	TopicDefinitions []TopicDefinition `json:"topic_definitions"`
	EmailAvailable   bool              `json:"email_available"`
	EmailAddress     string            `json:"email_address"`
	DigestTime       string            `json:"digest_time" example:"09:00"`
	DigestTimezone   string            `json:"digest_timezone" example:"Europe/Lisbon"`
	DigestConfigured bool              `json:"digest_configured"`
	Mutes            []Mute            `json:"mutes"`
}

type PreferenceUpdate struct {
	Preferences    Preferences `json:"preferences"`
	DigestTime     string      `json:"digest_time" pattern:"^[0-2][0-9]:[0-5][0-9]$"`
	DigestTimezone string      `json:"digest_timezone"`
}

type MuteScope string

const (
	MuteScopeAccount   MuteScope = "account"
	MuteScopeWorkspace MuteScope = "workspace"
)

func (scope MuteScope) valid() bool {
	return scope == MuteScopeAccount || scope == MuteScopeWorkspace
}

type MuteCreate struct {
	Scope       MuteScope `json:"scope" enum:"account,workspace"`
	WorkspaceID string    `json:"workspace_id,omitempty"`
	EndsAt      time.Time `json:"ends_at" format:"date-time"`
}

type MuteActor = workspaceaccess.ActorFacts

type Mute struct {
	ID            string    `json:"id"`
	Scope         MuteScope `json:"scope" enum:"account,workspace"`
	WorkspaceID   string    `json:"workspace_id,omitempty"`
	WorkspaceName string    `json:"workspace_name,omitempty"`
	StartsAt      time.Time `json:"starts_at"`
	EndsAt        time.Time `json:"ends_at"`
}

type createInput struct {
	UserID        string
	WorkspaceID   string
	Type          string
	Title         string
	Body          string
	Href          string
	DedupKey      string
	Payload       map[string]any
	Actions       []models.NotificationAction
	SuppressEmail bool
}

type WorkspaceInvitationEmailInput struct {
	InvitationID  string
	WorkspaceID   string
	Recipient     string
	WorkspaceName string
	InviterName   string
	Role          string
	ExpiresAt     time.Time
	RawToken      string
	DeliveryKey   string
}

type EmailDelivery struct {
	Status string
	JobID  string
}

type InvitationDeliveryEvidence struct {
	EventID      string
	InvitationID string
	DeliveryID   string
	Outcome      string
	OccurredAt   time.Time
}

type InvitationDeliveryEvidenceResult struct {
	Duplicate bool
}

type NotificationPage struct {
	Items       []models.UserNotification `json:"items"`
	NextCursor  string                    `json:"next_cursor,omitempty"`
	UnreadCount int                       `json:"unread_count"`
}

// EmailMessage is rendered notification content accepted by a delivery
// adapter. Password reset and identity email use separate capabilities.
type EmailMessage struct {
	Recipient      string
	Title          string
	Body           string
	ActionURL      string
	PreferencesURL string
	IdempotencyKey string
}

// EmailDeliveryPort is the complete delivery capability owned by the
// notification module.
type EmailDeliveryPort interface {
	DeliverNotificationEmail(context.Context, EmailMessage) error
	DeliverWorkspaceInvitationEmail(context.Context, transactionalmail.WorkspaceInvitationMessage) error
}

type Service struct {
	db        *bun.DB
	email     EmailDeliveryPort
	encryptor *servicecrypto.TokenEncryptor
	publicURL string
	now       func() time.Time
	// beforeDigestPreferenceLock is a deterministic concurrency seam for tests.
	beforeDigestPreferenceLock func()
	// beforeOptionalMuteCheck is a deterministic producer-boundary seam for tests.
	beforeOptionalMuteCheck func()
	// Mute persistence seams let contention tests prove final durable state.
	beforeMuteCreatePersist func()
	beforeMuteEndPersist    func()
}

type Options struct {
	EmailDelivery EmailDeliveryPort
	Encryptor     *servicecrypto.TokenEncryptor
	PublicURL     string
}

func NewService(db *bun.DB, options ...Options) *Service {
	service := &Service{db: db, now: func() time.Time { return time.Now().UTC() }}
	if len(options) > 0 {
		service.email = options[0].EmailDelivery
		service.encryptor = options[0].Encryptor
		service.publicURL = strings.TrimRight(strings.TrimSpace(options[0].PublicURL), "/")
	}
	return service
}

func (s *Service) CreateMute(ctx context.Context, actor MuteActor, input MuteCreate) (Mute, error) {
	now := s.now().UTC()
	userID, input, err := normalizeMuteCreate(actor, input, now)
	if err != nil {
		return Mute{}, err
	}
	if err := s.authorizeMuteCreate(ctx, actor, input); err != nil {
		return Mute{}, err
	}
	id := uuid.NewSHA1(uuid.NameSpaceOID, []byte("notification-mute\x00"+userID+"\x00"+string(input.Scope)+"\x00"+input.WorkspaceID)).String()
	row := &models.UserNotificationMute{
		ID: id, UserID: userID, Scope: string(input.Scope), WorkspaceID: input.WorkspaceID,
		StartsAt: now, EndsAt: input.EndsAt, CreatedAt: now, UpdatedAt: now,
	}
	if s.beforeMuteCreatePersist != nil {
		s.beforeMuteCreatePersist()
	}
	_, err = s.db.NewInsert().Model(row).
		On("CONFLICT (id) DO UPDATE").
		Set("starts_at = EXCLUDED.starts_at").
		Set("ends_at = EXCLUDED.ends_at").
		Set("ended_at = NULL").
		Set("updated_at = EXCLUDED.updated_at").
		Exec(ctx)
	if err != nil {
		return Mute{}, err
	}
	return s.muteView(ctx, s.db, *row)
}

func normalizeMuteCreate(actor MuteActor, input MuteCreate, now time.Time) (string, MuteCreate, error) {
	userID := strings.TrimSpace(actor.UserID)
	input.Scope = MuteScope(strings.TrimSpace(string(input.Scope)))
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	input.EndsAt = input.EndsAt.UTC()
	if userID == "" || !input.EndsAt.After(now) ||
		(input.Scope == MuteScopeAccount && input.WorkspaceID != "") ||
		(input.Scope == MuteScopeWorkspace && input.WorkspaceID == "") || !input.Scope.valid() {
		return "", MuteCreate{}, ErrInvalidMute
	}
	return userID, input, nil
}

func (s *Service) authorizeMuteCreate(ctx context.Context, actor MuteActor, input MuteCreate) error {
	workspaceBindingID := strings.TrimSpace(actor.CredentialWorkspaceID)
	if workspaceBindingID != "" && (input.Scope != MuteScopeWorkspace || input.WorkspaceID != workspaceBindingID) {
		return ErrMuteWorkspaceAccess
	}
	if input.Scope != MuteScopeWorkspace {
		return nil
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, input.WorkspaceID, actor, workspaceaccess.LevelRead)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return ErrMuteWorkspaceAccess
	}
	return nil
}

func (s *Service) EndMute(ctx context.Context, actor MuteActor, muteID string) error {
	now := s.now().UTC()
	userID := strings.TrimSpace(actor.UserID)
	workspaceBindingID := strings.TrimSpace(actor.CredentialWorkspaceID)
	var mute models.UserNotificationMute
	if err := s.db.NewSelect().Model(&mute).
		Where("id = ? AND user_id = ?", strings.TrimSpace(muteID), userID).
		Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return ErrMuteNotFound
	} else if err != nil {
		return err
	}
	if workspaceBindingID != "" && (MuteScope(mute.Scope) != MuteScopeWorkspace || mute.WorkspaceID != workspaceBindingID) {
		return ErrMuteWorkspaceAccess
	}
	if !mute.EndedAt.IsZero() || !mute.EndsAt.After(now) {
		return nil
	}
	if s.beforeMuteEndPersist != nil {
		s.beforeMuteEndPersist()
	}
	_, err := s.db.NewUpdate().Model((*models.UserNotificationMute)(nil)).
		Set("ended_at = ?", now).Set("updated_at = ?", now).
		Where("id = ? AND user_id = ? AND ended_at IS NULL AND ends_at > ?", strings.TrimSpace(muteID), strings.TrimSpace(userID), now).
		Exec(ctx)
	if err != nil {
		return err
	}
	// Another EndMute may have won after the read. Ending an existing Mute is
	// idempotent so retries and concurrent transports converge safely.
	return nil
}

func (s *Service) ResolveEffectiveMute(ctx context.Context, userID, workspaceID string) (Mute, error) {
	var row models.UserNotificationMute
	workspaceID = strings.TrimSpace(workspaceID)
	query := s.scopedActiveMuteQuery(s.db, userID, workspaceID, true, s.now().UTC()).Model(&row)
	if workspaceID != "" {
		query = query.
			OrderExpr("CASE WHEN scope = ? AND workspace_id = ? THEN 0 ELSE 1 END", MuteScopeWorkspace, workspaceID)
	}
	query = query.Order("ends_at DESC").Limit(1)
	if err := query.Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return Mute{}, nil
	} else if err != nil {
		return Mute{}, err
	}
	return s.muteView(ctx, s.db, row)
}

func (s *Service) scopedActiveMuteQuery(db bun.IDB, userID, workspaceID string, workspaceKnown bool, now time.Time) *bun.SelectQuery {
	query := db.NewSelect().Model((*models.UserNotificationMute)(nil)).
		Where("user_id = ? AND ended_at IS NULL AND starts_at <= ? AND ends_at > ?", strings.TrimSpace(userID), now, now)
	if !workspaceKnown {
		return query
	}
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return query.Where("scope = ?", MuteScopeAccount)
	}
	return query.Where("scope = ? OR (scope = ? AND workspace_id = ?)", MuteScopeAccount, MuteScopeWorkspace, workspaceID)
}

func (s *Service) isMutedWithDB(ctx context.Context, db bun.IDB, userID, workspaceID string, workspaceKnown bool) (bool, error) {
	return s.scopedActiveMuteQuery(db, userID, workspaceID, workspaceKnown, s.now().UTC()).Exists(ctx)
}

func (s *Service) listActiveMutes(ctx context.Context, db bun.IDB, userID, workspaceBindingID string) ([]Mute, error) {
	var rows []models.UserNotificationMute
	query := s.scopedActiveMuteQuery(db, userID, "", false, s.now().UTC()).Model(&rows)
	if workspaceBindingID = strings.TrimSpace(workspaceBindingID); workspaceBindingID != "" {
		query = query.Where("scope = ? AND workspace_id = ?", MuteScopeWorkspace, workspaceBindingID)
	}
	if err := query.
		OrderExpr("CASE WHEN scope = ? THEN 0 ELSE 1 END", MuteScopeAccount).
		Order("ends_at ASC", "id ASC").Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	workspaceIDs := make([]string, 0, len(rows))
	seenWorkspaces := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		if MuteScope(row.Scope) == MuteScopeWorkspace && row.WorkspaceID != "" {
			if _, seen := seenWorkspaces[row.WorkspaceID]; !seen {
				seenWorkspaces[row.WorkspaceID] = struct{}{}
				workspaceIDs = append(workspaceIDs, row.WorkspaceID)
			}
		}
	}
	workspaceNames := make(map[string]string, len(workspaceIDs))
	if len(workspaceIDs) > 0 {
		var workspaces []struct {
			ID   string `bun:"id"`
			Name string `bun:"name"`
		}
		if err := db.NewSelect().Model((*models.Workspace)(nil)).Column("id", "name").
			Where("id IN (?)", bun.List(workspaceIDs)).
			Where("EXISTS (SELECT 1 FROM workspace_members AS member WHERE member.workspace_id = workspace.id AND member.user_id = ? AND member.status = ?)", strings.TrimSpace(userID), models.WorkspaceMemberStatusActive).
			Scan(ctx, &workspaces); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		for _, ws := range workspaces {
			workspaceNames[ws.ID] = ws.Name
		}
	}
	mutes := make([]Mute, 0, len(rows))
	for _, row := range rows {
		view := Mute{ID: row.ID, Scope: MuteScope(row.Scope), WorkspaceID: row.WorkspaceID, StartsAt: row.StartsAt, EndsAt: row.EndsAt}
		if MuteScope(row.Scope) == MuteScopeWorkspace {
			view.WorkspaceName = workspaceNames[row.WorkspaceID]
			if view.WorkspaceName == "" {
				continue
			}
		}
		mutes = append(mutes, view)
	}
	return mutes, nil
}

func (s *Service) muteView(ctx context.Context, db bun.IDB, row models.UserNotificationMute) (Mute, error) {
	view := Mute{ID: row.ID, Scope: MuteScope(row.Scope), WorkspaceID: row.WorkspaceID, StartsAt: row.StartsAt, EndsAt: row.EndsAt}
	if MuteScope(row.Scope) != MuteScopeWorkspace || row.WorkspaceID == "" {
		return view, nil
	}
	err := db.NewSelect().Model((*models.Workspace)(nil)).Column("name").
		Where("id = ?", row.WorkspaceID).
		Where("EXISTS (SELECT 1 FROM workspace_members AS member WHERE member.workspace_id = workspace.id AND member.user_id = ? AND member.status = ?)", row.UserID, models.WorkspaceMemberStatusActive).
		Scan(ctx, &view.WorkspaceName)
	if errors.Is(err, sql.ErrNoRows) {
		return view, nil
	}
	return view, err
}

// reviewOnlyApproverTopics are the workspace topics a review-only approver still
// receives: reviews, published posts (both inside their review scope) and
// notices about their own access and account. It is an allowlist, so a topic
// added later stays private until it is listed here.
var reviewOnlyApproverTopics = map[string]bool{
	TypePostReview:        true,
	TypePostPublished:     true,
	TypeWorkspaceInvite:   true,
	TypeOwnershipTransfer: true,
	TypeSecurityAction:    true,
	TypeAccessChanged:     true,
}

// createWithDB is reachable only after notification-owned outcome
// materialization has selected policy and presentation.
func (s *Service) createWithDB(ctx context.Context, db bun.IDB, input createInput) error {
	if err := validateCreateInput(input); err != nil {
		return err
	}
	policy, _ := topicPolicyFor(input.Type)
	admitted, err := workspaceAdmitsRecipient(ctx, db, input)
	if err != nil || !admitted {
		return err
	}
	preferences, err := s.getPreferences(ctx, db, input.UserID)
	if err != nil {
		return err
	}
	preference := preferences[input.Type]
	deliverInApp := preference.InApp || policy.definition.CriticalInApp
	deliverEmail, err := s.shouldDeliverOptionalEmail(ctx, db, input, preference)
	if err != nil {
		return err
	}
	if !deliverInApp && !deliverEmail {
		return nil
	}
	if deliverInApp {
		if err := s.storeInAppNotification(ctx, db, input); err != nil {
			return err
		}
	}
	if !deliverEmail {
		return nil
	}
	if preference.EmailFrequency == EmailFrequencyDaily && !policy.definition.Transactional {
		return s.enqueueDigestItemWithDB(ctx, db, input)
	}
	return s.enqueueEmailWithDB(ctx, db, input)
}

// workspaceAdmitsRecipient locks the notification's workspace, when it has one,
// and reports whether the recipient may hear about this topic there. An account
// deleted since it asked for a review hears nothing. Producers
// address every member of a workspace. A review-only approver gets no
// notification or email about what they cannot read.
func workspaceAdmitsRecipient(ctx context.Context, db bun.IDB, input createInput) (bool, error) {
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	if workspaceID == "" {
		return true, nil
	}
	if err := organizationguard.LockWorkspace(ctx, db, workspaceID); err != nil {
		return false, err
	}
	if reviewOnlyApproverTopics[input.Type] {
		return db.NewSelect().Model((*models.User)(nil)).Where("id = ?", input.UserID).Exists(ctx)
	}
	confined, err := workspaceaccess.ConfinedToReview(ctx, db, workspaceID, input.UserID)
	if err != nil {
		return false, err
	}
	return !confined, nil
}

func validateCreateInput(input createInput) error {
	if strings.TrimSpace(input.UserID) == "" || strings.TrimSpace(input.Type) == "" {
		return fmt.Errorf("notification user and type are required")
	}
	if _, knownTopic := topicPolicyFor(input.Type); !knownTopic {
		return fmt.Errorf("%w: unknown topic %q", ErrInvalidOutcome, input.Type)
	}
	return nil
}

func (s *Service) shouldDeliverOptionalEmail(
	ctx context.Context,
	db bun.IDB,
	input createInput,
	preference ChannelPreference,
) (bool, error) {
	if preference.EmailFrequency == EmailFrequencyOff || s.email == nil || input.SuppressEmail {
		return false, nil
	}
	policy, knownTopic := topicPolicyFor(input.Type)
	if knownTopic && policy.definition.Transactional {
		return true, nil
	}
	if s.beforeOptionalMuteCheck != nil {
		s.beforeOptionalMuteCheck()
	}
	muted, err := s.isMutedWithDB(ctx, db, input.UserID, input.WorkspaceID, true)
	return !muted, err
}

func (s *Service) storeInAppNotification(ctx context.Context, db bun.IDB, input createInput) error {
	payloadValues := make(map[string]any, len(input.Payload)+1)
	for key, value := range input.Payload {
		payloadValues[key] = value
	}
	actions := safeActions(input.Actions)
	if len(actions) > 0 {
		payloadValues["actions"] = actions
	}
	payload, err := json.Marshal(payloadValues)
	if err != nil {
		return fmt.Errorf("encode notification payload: %w", err)
	}
	notification := &models.UserNotification{
		ID:          uuid.NewString(),
		UserID:      input.UserID,
		WorkspaceID: input.WorkspaceID,
		Type:        input.Type,
		Title:       strings.TrimSpace(input.Title),
		Body:        strings.TrimSpace(input.Body),
		Href:        strings.TrimSpace(input.Href),
		PayloadJSON: string(payload),
		DedupKey:    strings.TrimSpace(input.DedupKey),
		CreatedAt:   s.now(),
	}
	query := db.NewInsert().Model(notification)
	if notification.DedupKey != "" {
		query = query.On("CONFLICT DO NOTHING")
	}
	_, err = query.Exec(ctx)
	return err
}

type emailDeliveryJob struct {
	DeliveryID          string            `json:"delivery_id"`
	InvitationID        string            `json:"invitation_id,omitempty"`
	Classification      string            `json:"classification,omitempty"`
	UserID              string            `json:"user_id,omitempty"`
	WorkspaceID         string            `json:"workspace_id,omitempty"`
	WorkspaceScopeKnown bool              `json:"workspace_scope_known,omitempty"`
	Type                string            `json:"type,omitempty"`
	Title               string            `json:"title,omitempty"`
	Body                string            `json:"body,omitempty"`
	SemanticData        map[string]string `json:"semantic_data,omitempty"`
	Href                string            `json:"href,omitempty"`
	Recipient           string            `json:"recipient,omitempty"`
	WorkspaceName       string            `json:"workspace_name,omitempty"`
	InviterName         string            `json:"inviter_name,omitempty"`
	Role                string            `json:"role,omitempty"`
	AcceptURLEnc        []byte            `json:"accept_url_encrypted,omitempty"`
	ExpiresAt           time.Time         `json:"expires_at,omitempty"`
	DeliveryWindowAt    time.Time         `json:"delivery_window_at,omitempty"`
	QueueRunwayDays     int               `json:"queue_runway_days,omitempty"`
}

func (s *Service) EnqueueWorkspaceInvitation(ctx context.Context, input WorkspaceInvitationEmailInput) (EmailDelivery, error) {
	var delivery EmailDelivery
	err := s.db.RunInTx(ctx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
		var err error
		delivery, err = s.enqueueWorkspaceInvitation(txCtx, tx, input)
		return err
	})
	return delivery, err
}

// EnqueueWorkspaceInvitationTx stores an invitation email in the caller's
// transaction so its delivery metadata can commit atomically with the job.
func (s *Service) EnqueueWorkspaceInvitationTx(ctx context.Context, tx bun.Tx, input WorkspaceInvitationEmailInput) (EmailDelivery, error) {
	return s.enqueueWorkspaceInvitation(ctx, tx, input)
}

func (s *Service) enqueueWorkspaceInvitation(ctx context.Context, db bun.IDB, input WorkspaceInvitationEmailInput) (EmailDelivery, error) {
	if s.email == nil || s.encryptor == nil || s.publicURL == "" {
		return EmailDelivery{Status: EmailDeliveryUnavailable}, nil
	}
	if !workspaceInvitationEmailInputValid(input) {
		return EmailDelivery{Status: EmailDeliveryFailed}, fmt.Errorf("workspace invitation delivery facts are required")
	}
	workspaceID := strings.TrimSpace(input.WorkspaceID)
	if err := organizationguard.LockWorkspace(ctx, db, workspaceID); err != nil {
		return EmailDelivery{Status: EmailDeliveryFailed}, err
	}
	if !publicHTTPURLValid(s.publicURL) {
		return EmailDelivery{Status: EmailDeliveryUnavailable}, nil
	}
	acceptURL := s.publicURL + "/invite?token=" + url.QueryEscape(strings.TrimSpace(input.RawToken))
	acceptURLEnc, err := s.encryptor.Encrypt(acceptURL)
	if err != nil {
		return EmailDelivery{Status: EmailDeliveryFailed}, fmt.Errorf("encrypt workspace invitation acceptance URL: %w", err)
	}
	jobID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("workspace-invitation\x00"+input.DeliveryKey)).String()
	payload, err := json.Marshal(emailDeliveryJob{
		DeliveryID: jobID, InvitationID: strings.TrimSpace(input.InvitationID), Classification: EmailClassificationTransactional,
		Recipient: strings.TrimSpace(input.Recipient), WorkspaceName: strings.TrimSpace(input.WorkspaceName),
		InviterName: strings.TrimSpace(input.InviterName), Role: strings.TrimSpace(input.Role),
		AcceptURLEnc: acceptURLEnc, ExpiresAt: input.ExpiresAt,
	})
	if err != nil {
		return EmailDelivery{Status: EmailDeliveryFailed}, fmt.Errorf("encode workspace invitation email job: %w", err)
	}
	if _, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeEmailDelivery, Payload: string(payload), RunAt: s.now(), ID: jobID, Coalesce: true}); err != nil {
		return EmailDelivery{Status: EmailDeliveryFailed}, err
	}
	return EmailDelivery{Status: EmailDeliveryQueued, JobID: jobID}, nil
}

func workspaceInvitationEmailInputValid(input WorkspaceInvitationEmailInput) bool {
	return strings.TrimSpace(input.InvitationID) != "" &&
		strings.TrimSpace(input.WorkspaceID) != "" &&
		strings.TrimSpace(input.Recipient) != "" &&
		strings.TrimSpace(input.RawToken) != "" &&
		strings.TrimSpace(input.DeliveryKey) != ""
}

func publicHTTPURLValid(rawURL string) bool {
	publicURL, err := url.Parse(rawURL)
	return err == nil &&
		(publicURL.Scheme == "http" || publicURL.Scheme == "https") &&
		publicURL.Host != "" && publicURL.User == nil
}

func (s *Service) ResolveEmailDeliveryStatus(ctx context.Context, jobID, fallback string) (string, error) {
	if fallback == EmailDeliveryDelivered || fallback == EmailDeliveryFailed {
		return fallback, nil
	}
	if strings.TrimSpace(jobID) == "" {
		return fallback, nil
	}
	var status string
	err := s.db.NewSelect().Model((*models.Job)(nil)).Column("status").Where("id = ?", jobID).Scan(ctx, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return fallback, nil
	}
	if err != nil {
		return "", err
	}
	switch status {
	case jobregistry.StatusCompleted:
		return EmailDeliverySent, nil
	case jobregistry.StatusFailed:
		return EmailDeliveryFailed, nil
	default:
		return EmailDeliveryQueued, nil
	}
}

// RecordInvitationDeliveryEvidenceWithDB stores redacted provider evidence.
// Invitation lifecycle validation and mutation remain with Workspace team.
func (s *Service) RecordInvitationDeliveryEvidenceWithDB(
	ctx context.Context,
	db bun.IDB,
	event InvitationDeliveryEvidence,
) (InvitationDeliveryEvidenceResult, error) {
	event, err := normalizeInvitationDeliveryEvidence(event)
	if err != nil {
		return InvitationDeliveryEvidenceResult{}, err
	}
	evidence := &models.WorkspaceInvitationDeliveryEvent{
		EventID: event.EventID, InvitationID: event.InvitationID, DeliveryID: event.DeliveryID,
		Outcome: event.Outcome, OccurredAt: event.OccurredAt, CreatedAt: s.now(),
	}
	inserted, err := db.NewInsert().Model(evidence).On("CONFLICT DO NOTHING").Exec(ctx)
	if err != nil {
		return InvitationDeliveryEvidenceResult{}, err
	}
	rows, err := inserted.RowsAffected()
	return InvitationDeliveryEvidenceResult{Duplicate: rows == 0}, err
}

func normalizeInvitationDeliveryEvidence(event InvitationDeliveryEvidence) (InvitationDeliveryEvidence, error) {
	event.EventID = strings.TrimSpace(event.EventID)
	event.InvitationID = strings.TrimSpace(event.InvitationID)
	event.DeliveryID = strings.TrimSpace(event.DeliveryID)
	event.Outcome = strings.TrimSpace(event.Outcome)
	if event.EventID == "" || event.InvitationID == "" || event.DeliveryID == "" || event.OccurredAt.IsZero() {
		return InvitationDeliveryEvidence{}, errors.New("delivery callback fields are required")
	}
	if event.Outcome != EmailDeliveryDelivered && event.Outcome != EmailDeliveryFailed {
		return InvitationDeliveryEvidence{}, errors.New("delivery callback outcome is invalid")
	}
	event.OccurredAt = event.OccurredAt.UTC()
	return event, nil
}

func (s *Service) enqueueEmailWithDB(ctx context.Context, db bun.IDB, input createInput) error {
	jobID := uuid.NewString()
	if dedupKey := strings.TrimSpace(input.DedupKey); dedupKey != "" {
		jobID = uuid.NewSHA1(uuid.NameSpaceOID, []byte(input.UserID+"\x00"+dedupKey)).String()
	}
	href := strings.TrimSpace(input.Href)
	if !isSafeLocalNotificationHref(href) {
		href = ""
	}
	classification := ""
	policy, knownTopic := topicPolicyFor(input.Type)
	if knownTopic && policy.definition.Transactional {
		classification = EmailClassificationRequired
	}
	payload, err := json.Marshal(emailDeliveryJob{
		DeliveryID:          jobID,
		Classification:      classification,
		UserID:              input.UserID,
		WorkspaceID:         strings.TrimSpace(input.WorkspaceID),
		WorkspaceScopeKnown: true,
		Type:                input.Type,
		Title:               strings.TrimSpace(input.Title),
		Body:                strings.TrimSpace(input.Body),
		SemanticData:        notificationSemanticData(input),
		Href:                href,
	})
	if err != nil {
		return fmt.Errorf("encode notification email job: %w", err)
	}
	_, _, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeEmailDelivery, Payload: string(payload), RunAt: s.now(), ID: jobID, Coalesce: true})
	return err
}

func (s *Service) enqueueDigestItemWithDB(ctx context.Context, db bun.IDB, input createInput) error {
	if s.beforeDigestPreferenceLock != nil {
		s.beforeDigestPreferenceLock()
	}
	settings, err := s.lockPreferenceSettings(ctx, db, input.UserID)
	if err != nil {
		return err
	}
	preference := settings.Preferences[input.Type]
	if preference.EmailFrequency == EmailFrequencyOff {
		return nil
	}
	if preference.EmailFrequency == EmailFrequencyImmediate {
		return s.enqueueEmailWithDB(ctx, db, input)
	}
	windowAt, err := nextDigestWindow(s.now(), settings.DigestTime, settings.DigestTimezone)
	if err != nil {
		return err
	}
	dedupKey := strings.TrimSpace(input.DedupKey)
	itemID := uuid.NewString()
	if dedupKey != "" {
		itemID = uuid.NewSHA1(uuid.NameSpaceOID, []byte("notification-digest-item\x00"+input.UserID+"\x00"+dedupKey)).String()
	}
	href := strings.TrimSpace(input.Href)
	if !isSafeLocalNotificationHref(href) {
		href = ""
	}
	item := &models.UserNotificationDigestItem{
		ID: itemID, UserID: input.UserID, WorkspaceID: strings.TrimSpace(input.WorkspaceID), WorkspaceScopeKnown: true, Type: input.Type,
		Title: strings.TrimSpace(input.Title), Body: strings.TrimSpace(input.Body), Href: href,
		DedupKey: dedupKey, DeliveryWindowAt: windowAt, CreatedAt: s.now(),
	}
	if _, err := db.NewInsert().Model(item).On("CONFLICT DO NOTHING").Exec(ctx); err != nil {
		return fmt.Errorf("store notification digest item: %w", err)
	}
	return s.enqueueDigestJobWithDB(ctx, db, input.UserID, windowAt)
}

func (s *Service) enqueueDigestJobWithDB(ctx context.Context, db bun.IDB, userID string, windowAt time.Time) error {
	jobID := uuid.NewSHA1(uuid.NameSpaceOID, []byte("notification-digest\x00"+userID+"\x00"+windowAt.Format(time.RFC3339Nano))).String()
	payload, err := json.Marshal(emailDeliveryJob{
		DeliveryID: jobID, Classification: EmailClassificationDailyDigest,
		UserID: userID, DeliveryWindowAt: windowAt,
	})
	if err != nil {
		return fmt.Errorf("encode notification digest job: %w", err)
	}
	_, _, err = jobregistry.Enqueue(ctx, db, jobregistry.Spec{Type: JobTypeEmailDelivery, Payload: string(payload), RunAt: windowAt, ID: jobID, Coalesce: true})
	return err
}

func nextDigestWindow(now time.Time, digestTime, timezone string) (time.Time, error) {
	hour, minute, err := parseDigestTime(digestTime)
	if err != nil {
		return time.Time{}, err
	}
	location, err := time.LoadLocation(strings.TrimSpace(timezone))
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: digest timezone is invalid", ErrInvalidPreferences)
	}
	localNow := now.In(location)
	window := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), hour, minute, 0, 0, location)
	if !window.After(localNow) {
		window = time.Date(localNow.Year(), localNow.Month(), localNow.Day()+1, hour, minute, 0, 0, location)
	}
	return window.UTC(), nil
}

func parseDigestTime(value string) (int, int, error) {
	parsed, err := time.Parse("15:04", strings.TrimSpace(value))
	if err != nil || parsed.Format("15:04") != strings.TrimSpace(value) {
		return 0, 0, fmt.Errorf("%w: digest time must use HH:MM", ErrInvalidPreferences)
	}
	return parsed.Hour(), parsed.Minute(), nil
}

func (s *Service) HandleJob(ctx context.Context, jobType, payload string) error {
	if jobType == jobregistry.TypeQueueReminderSweep {
		return s.RunQueueReminderSweep(ctx)
	}
	if jobType != JobTypeEmailDelivery {
		return fmt.Errorf("unsupported notification job type %q", jobType)
	}
	if s.email == nil {
		return fmt.Errorf("notification email delivery is not configured")
	}
	var job emailDeliveryJob
	if err := json.Unmarshal([]byte(payload), &job); err != nil {
		return fmt.Errorf("decode notification email job: %w", err)
	}
	if job.Classification == EmailClassificationTransactional {
		return s.handleWorkspaceInvitationEmail(ctx, job)
	}
	if job.Classification == EmailClassificationDailyDigest {
		return s.handleDailyDigestEmail(ctx, job)
	}
	if job.Classification == EmailClassificationQueueReminder {
		return s.handleQueueReminderEmail(ctx, job)
	}
	return s.handleImmediateEmail(ctx, job)
}

func (s *Service) handleImmediateEmail(ctx context.Context, job emailDeliveryJob) error {
	deliver, err := s.shouldDeliverImmediateJob(ctx, job)
	if err != nil {
		return err
	}
	if !deliver {
		return nil
	}
	var email string
	err = s.db.NewSelect().Model((*models.User)(nil)).
		Column("email").Where("id = ?", job.UserID).Scan(ctx, &email)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("load notification email recipient: %w", err)
	}
	actionURL := ""
	if job.Href != "" && s.publicURL != "" {
		actionURL = s.publicURL + currentHref(job.Href)
	}
	preferencesURL := ""
	if job.Classification != EmailClassificationRequired && s.publicURL != "" {
		preferencesURL = s.publicURL + "/settings?tab=notifications"
	}
	title, body := notificationEmailPresentation(job)
	err = s.email.DeliverNotificationEmail(ctx, EmailMessage{
		Recipient:      email,
		Title:          title,
		Body:           body,
		ActionURL:      actionURL,
		PreferencesURL: preferencesURL,
		IdempotencyKey: "notification-" + job.DeliveryID,
	})
	if err != nil && job.Classification == EmailClassificationRequired {
		// Provider responses may echo action content. Required notifications can
		// carry sensitive account actions, so worker evidence uses a fixed error.
		return errors.New("required notification email delivery failed")
	}
	return err
}

func notificationSemanticData(input createInput) map[string]string {
	if input.Type != TypeOwnershipTransfer || input.Payload["kind"] != OwnershipTransferSemanticKind {
		return nil
	}
	organizationName, _ := input.Payload["organization_name"].(string)
	organizationName = strings.TrimSpace(organizationName)
	if organizationName == "" {
		return nil
	}
	return map[string]string{"kind": OwnershipTransferSemanticKind, "organization_name": organizationName}
}

func notificationEmailPresentation(job emailDeliveryJob) (string, string) {
	if job.Type != TypeOwnershipTransfer || job.SemanticData["kind"] != OwnershipTransferSemanticKind {
		return job.Title, job.Body
	}
	organizationName := strings.TrimSpace(job.SemanticData["organization_name"])
	if organizationName == "" {
		return job.Title, job.Body
	}
	return "Organization ownership / Propriedade da Organização",
		fmt.Sprintf("Review the ownership nomination for %s. Accept or decline before it expires.\n\nReveja a nomeação de propriedade de %s. Aceite ou recuse antes de expirar.", organizationName, organizationName)
}

func (s *Service) shouldDeliverImmediateJob(ctx context.Context, job emailDeliveryJob) (bool, error) {
	if job.Classification == EmailClassificationRequired {
		return true, nil
	}
	preferences, err := s.GetPreferences(ctx, job.UserID)
	if err != nil {
		return false, err
	}
	if preferences[job.Type].EmailFrequency != EmailFrequencyImmediate {
		return false, nil
	}
	muted, err := s.isMutedWithDB(ctx, s.db, job.UserID, job.WorkspaceID, job.WorkspaceScopeKnown)
	return !muted, err
}

func (s *Service) handleDailyDigestEmail(ctx context.Context, job emailDeliveryJob) error {
	if strings.TrimSpace(job.UserID) == "" || job.DeliveryWindowAt.IsZero() {
		return errors.New("daily digest user and delivery window are required")
	}
	items, total, err := s.loadDailyDigestItems(ctx, job.UserID, job.DeliveryID, job.DeliveryWindowAt)
	if err != nil || total == 0 {
		return err
	}
	var email string
	if err := s.db.NewSelect().Model((*models.User)(nil)).Column("email").Where("id = ?", job.UserID).Scan(ctx, &email); errors.Is(err, sql.ErrNoRows) {
		return nil
	} else if err != nil {
		return fmt.Errorf("load notification digest recipient: %w", err)
	}
	body := renderDailyDigestBody(items, total, s.publicURL)
	preferencesURL := ""
	if s.publicURL != "" {
		preferencesURL = s.publicURL + "/settings?tab=notifications"
	}
	if err := s.email.DeliverNotificationEmail(ctx, EmailMessage{
		Recipient: email, Title: "Your daily OpenPost digest", Body: body,
		PreferencesURL: preferencesURL, IdempotencyKey: "notification-digest-" + job.DeliveryID,
	}); err != nil {
		return err
	}
	_, err = s.db.NewUpdate().Model((*models.UserNotificationDigestItem)(nil)).
		Set("delivered_at = ?", s.now()).
		Where("user_id = ? AND delivery_id = ? AND delivered_at IS NULL", job.UserID, job.DeliveryID).
		Exec(ctx)
	return err
}

func (s *Service) loadDailyDigestItems(
	ctx context.Context,
	userID string,
	deliveryID string,
	windowAt time.Time,
) ([]models.UserNotificationDigestItem, int, error) {
	preferences, err := s.GetPreferences(ctx, userID)
	if err != nil {
		return nil, 0, err
	}
	dailyTypes := dailyEmailTypes(preferences)
	pendingDelete := s.db.NewDelete().Model((*models.UserNotificationDigestItem)(nil)).
		Where("user_id = ? AND delivery_window_at = ? AND delivered_at IS NULL", userID, windowAt).
		Where("delivery_id = '' OR delivery_id = ?", deliveryID)
	if len(dailyTypes) == 0 {
		_, err = pendingDelete.Exec(ctx)
		return nil, 0, err
	}
	if _, err = pendingDelete.Where("type NOT IN (?)", bun.List(dailyTypes)).Exec(ctx); err != nil {
		return nil, 0, fmt.Errorf("discard disabled notification digest items: %w", err)
	}
	if err = s.discardMutedDigestItems(ctx, userID, deliveryID, windowAt); err != nil {
		return nil, 0, fmt.Errorf("discard muted notification digest items: %w", err)
	}
	claimed, err := s.db.NewSelect().Model((*models.UserNotificationDigestItem)(nil)).
		Where("user_id = ? AND delivery_id = ? AND delivered_at IS NULL", userID, deliveryID).Count(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("inspect notification digest claim: %w", err)
	}
	if claimed == 0 {
		if _, err = s.db.NewUpdate().Model((*models.UserNotificationDigestItem)(nil)).
			Set("delivery_id = ?", deliveryID).
			Where("user_id = ? AND delivery_window_at = ? AND delivered_at IS NULL AND delivery_id = ''", userID, windowAt).
			Where("type IN (?)", bun.List(dailyTypes)).Exec(ctx); err != nil {
			return nil, 0, fmt.Errorf("claim notification digest items: %w", err)
		}
	}
	pending := s.db.NewSelect().Model((*models.UserNotificationDigestItem)(nil)).
		Where("user_id = ? AND delivery_id = ? AND delivered_at IS NULL", userID, deliveryID)
	total, err := pending.Count(ctx)
	if err != nil || total == 0 {
		return nil, int(total), err
	}
	var items []models.UserNotificationDigestItem
	if err = s.db.NewSelect().Model(&items).
		Where("user_id = ? AND delivery_id = ? AND delivered_at IS NULL", userID, deliveryID).
		Order("created_at ASC", "id ASC").Limit(20).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, 0, fmt.Errorf("load notification digest items: %w", err)
	}
	return items, int(total), nil
}

func (s *Service) discardMutedDigestItems(ctx context.Context, userID, deliveryID string, windowAt time.Time) error {
	var candidates []models.UserNotificationDigestItem
	if err := s.db.NewSelect().Model(&candidates).
		Column("id", "workspace_id", "workspace_scope_known").
		Where("user_id = ? AND delivery_window_at = ? AND delivered_at IS NULL", userID, windowAt).
		Where("delivery_id = '' OR delivery_id = ?", deliveryID).Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	mutedByScope := map[string]bool{}
	mutedIDs := make([]string, 0)
	for _, item := range candidates {
		key := fmt.Sprintf("%t\x00%s", item.WorkspaceScopeKnown, item.WorkspaceID)
		muted, found := mutedByScope[key]
		if !found {
			var err error
			muted, err = s.isMutedWithDB(ctx, s.db, userID, item.WorkspaceID, item.WorkspaceScopeKnown)
			if err != nil {
				return err
			}
			mutedByScope[key] = muted
		}
		if muted {
			mutedIDs = append(mutedIDs, item.ID)
		}
	}
	if len(mutedIDs) == 0 {
		return nil
	}
	_, err := s.db.NewDelete().Model((*models.UserNotificationDigestItem)(nil)).Where("id IN (?)", bun.List(mutedIDs)).Exec(ctx)
	return err
}

func renderDailyDigestBody(items []models.UserNotificationDigestItem, total int, publicURL string) string {
	const maxBodyRunes = 1900
	var builder strings.Builder
	for index, item := range items {
		line := fmt.Sprintf("%d. %s", index+1, truncateRunes(strings.Join(strings.Fields(item.Title), " "), 120))
		if body := strings.TrimSpace(item.Body); body != "" {
			line += " — " + truncateRunes(strings.Join(strings.Fields(body), " "), 240)
		}
		// Stored hrefs are validated local paths; keep each link on its item's line.
		if href := strings.TrimSpace(item.Href); href != "" && publicURL != "" && isSafeLocalNotificationHref(href) {
			line += " " + publicURL + currentHref(href)
		}
		if index > 0 {
			line = "\n" + line
		}
		if len([]rune(builder.String()+line)) > maxBodyRunes {
			break
		}
		builder.WriteString(line)
	}
	shown := strings.Count(builder.String(), "\n") + 1
	if total > shown {
		remaining := total - shown
		if remaining == 1 {
			builder.WriteString("\n1 more notification is included in this digest.")
		} else {
			fmt.Fprintf(&builder, "\n%d more notifications are included in this digest.", remaining)
		}
	}
	return builder.String()
}

func truncateRunes(value string, limit int) string {
	characters := []rune(value)
	if len(characters) <= limit {
		return value
	}
	return string(characters[:limit-1]) + "…"
}

func (s *Service) handleWorkspaceInvitationEmail(ctx context.Context, job emailDeliveryJob) error {
	if s.email == nil || s.encryptor == nil {
		return fmt.Errorf("transactional workspace invitation delivery is not configured")
	}
	acceptURL, err := s.encryptor.Decrypt(job.AcceptURLEnc)
	if err != nil || strings.TrimSpace(acceptURL) == "" {
		return errors.New("workspace invitation acceptance URL could not be decrypted")
	}
	err = s.email.DeliverWorkspaceInvitationEmail(ctx, transactionalmail.WorkspaceInvitationMessage{
		Recipient: job.Recipient, WorkspaceName: job.WorkspaceName, InviterName: job.InviterName,
		Role: job.Role, AcceptURL: acceptURL, ExpiresAt: job.ExpiresAt,
		IdempotencyKey: "notification-" + job.DeliveryID,
	})
	if err != nil {
		// Provider responses may echo request content. Keep the acceptance URL
		// out of worker logs and telemetry by returning a fixed error.
		return errors.New("workspace invitation email delivery failed")
	}
	return nil
}

func (s *Service) List(ctx context.Context, userID, workspaceID, credentialWorkspaceID, cursor string, limit int) (NotificationPage, error) {
	if limit <= 0 || limit > 100 {
		limit = 30
	}
	// A workspace-bound credential must not see account-wide rows. Those rows
	// carry content from other workspaces, such as pending invitations with
	// their invitation IDs and workspace names.
	strictWorkspace := strings.TrimSpace(credentialWorkspaceID) != ""
	var items []models.UserNotification
	query := s.db.NewSelect().Model(&items).
		Where("user_id = ?", userID).
		Order("created_at DESC", "id DESC").
		Limit(int64(limit + 1))
	if workspaceID != "" {
		if strictWorkspace {
			query = query.Where("workspace_id = ?", workspaceID)
		} else {
			query = query.Where(visibleWorkspaceNotifications, workspaceID)
		}
	}
	if cursor != "" {
		createdAt, id, err := parseCursor(cursor)
		if err != nil {
			return NotificationPage{}, err
		}
		query = query.Where("(created_at, id) < (?, ?)", createdAt, id)
	}
	if err := query.Scan(ctx); err != nil && !errors.Is(err, sql.ErrNoRows) {
		return NotificationPage{}, err
	}
	for index := range items {
		restoreLinks(&items[index])
	}
	page := NotificationPage{Items: items}
	if len(page.Items) > limit {
		last := page.Items[limit-1]
		page.NextCursor = last.CreatedAt.UTC().Format(time.RFC3339Nano) + "|" + last.ID
		page.Items = page.Items[:limit]
	}
	if err := s.attachSubjects(ctx, userID, workspaceID, page.Items); err != nil {
		return NotificationPage{}, err
	}
	unreadQuery := s.db.NewSelect().Model((*models.UserNotification)(nil)).
		Where("user_id = ? AND read_at IS NULL", userID)
	if workspaceID != "" {
		if strictWorkspace {
			unreadQuery = unreadQuery.Where("workspace_id = ?", workspaceID)
		} else {
			unreadQuery = unreadQuery.Where(visibleWorkspaceNotifications, workspaceID)
		}
	}
	count, err := unreadQuery.Count(ctx)
	if err != nil {
		return NotificationPage{}, err
	}
	page.UnreadCount = int(count)
	return page, nil
}

func parseCursor(cursor string) (time.Time, string, error) {
	parts := strings.Split(cursor, "|")
	if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
		return time.Time{}, "", ErrInvalidCursor
	}
	createdAt, err := time.Parse(time.RFC3339Nano, parts[0])
	if err != nil {
		return time.Time{}, "", ErrInvalidCursor
	}
	return createdAt, parts[1], nil
}

// ResolveByDedupKeys retires stored notices for their original recipients.
// Preserve read timestamps and payload facts, but remove obsolete actions.
func (s *Service) ResolveByDedupKeys(ctx context.Context, db bun.IDB, userIDs, dedupKeys []string, title, body string) error {
	if len(userIDs) == 0 || len(dedupKeys) == 0 {
		return nil
	}
	rows := []models.UserNotification{}
	if err := db.NewSelect().Model(&rows).Column("id", "payload_json").
		Where("user_id IN (?)", bun.List(userIDs)).Where("dedup_key IN (?)", bun.List(dedupKeys)).Scan(ctx); err != nil {
		return err
	}
	for _, row := range rows {
		var payload map[string]json.RawMessage
		if err := json.Unmarshal([]byte(row.PayloadJSON), &payload); err != nil {
			return err
		}
		delete(payload, "actions")
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		if _, err := db.NewUpdate().Model((*models.UserNotification)(nil)).
			Set("read_at = COALESCE(read_at, ?), title = ?, body = ?, payload_json = ?", s.now(), strings.TrimSpace(title), strings.TrimSpace(body), string(encoded)).
			Where("id = ?", row.ID).Exec(ctx); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) MarkRead(ctx context.Context, userID, workspaceID string, ids []string, all bool) error {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return errWorkspaceScopeRequired
	}
	query := s.db.NewUpdate().Model((*models.UserNotification)(nil)).
		Set("read_at = ?", s.now()).
		Where("user_id = ? AND read_at IS NULL", userID).
		Where(visibleWorkspaceNotifications, workspaceID)
	if !all {
		if len(ids) == 0 {
			return nil
		}
		query = query.Where("id IN (?)", bun.List(ids))
	}
	_, err := query.Exec(ctx)
	return err
}

func (s *Service) Delete(ctx context.Context, userID, workspaceID string, ids []string, all bool) error {
	workspaceID = strings.TrimSpace(workspaceID)
	if workspaceID == "" {
		return errWorkspaceScopeRequired
	}
	query := s.db.NewDelete().Model((*models.UserNotification)(nil)).
		Where("user_id = ?", userID).
		Where(visibleWorkspaceNotifications, workspaceID)
	if !all {
		if len(ids) == 0 {
			return nil
		}
		query = query.Where("id IN (?)", bun.List(ids))
	}
	_, err := query.Exec(ctx)
	return err
}

func (s *Service) GetPreferences(ctx context.Context, userID string) (Preferences, error) {
	return s.getPreferences(ctx, s.db, userID)
}

func (s *Service) GetPreferenceSettings(ctx context.Context, userID string) (PreferenceSettings, error) {
	return s.getPreferenceSettings(ctx, s.db, userID)
}

func (s *Service) GetPreferenceSettingsForActor(ctx context.Context, actor MuteActor) (PreferenceSettings, error) {
	userID := strings.TrimSpace(actor.UserID)
	workspaceBindingID := strings.TrimSpace(actor.CredentialWorkspaceID)
	if workspaceBindingID == "" {
		return s.getPreferenceSettings(ctx, s.db, userID)
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).Authorize(ctx, workspaceBindingID, actor, workspaceaccess.LevelRead)
	if err != nil {
		return PreferenceSettings{}, err
	}
	if !decision.Allowed {
		return PreferenceSettings{}, ErrMuteWorkspaceAccess
	}
	mutes, err := s.listActiveMutes(ctx, s.db, userID, workspaceBindingID)
	if err != nil {
		return PreferenceSettings{}, err
	}
	return PreferenceSettings{Preferences: Preferences{}, TopicDefinitions: TopicDefinitions(), Mutes: mutes}, nil
}

func (s *Service) getPreferenceSettings(ctx context.Context, db bun.IDB, userID string) (PreferenceSettings, error) {
	preferences, err := s.getPreferences(ctx, db, userID)
	if err != nil {
		return PreferenceSettings{}, err
	}
	var email string
	if err := db.NewSelect().Model((*models.User)(nil)).
		Column("email").Where("id = ?", userID).Scan(ctx, &email); err != nil {
		return PreferenceSettings{}, err
	}
	var row models.UserNotificationPreference
	err = db.NewSelect().Model(&row).Where("user_id = ?", userID).Scan(ctx)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return PreferenceSettings{}, err
	}
	digestTime := "09:00"
	digestTimezone := "UTC"
	digestConfigured := false
	if err == nil {
		if strings.TrimSpace(row.DigestTime) != "" {
			digestTime = row.DigestTime
		}
		if strings.TrimSpace(row.DigestTimezone) != "" {
			digestTimezone = row.DigestTimezone
		}
		digestConfigured = row.DigestConfigured
	}
	mutes, err := s.listActiveMutes(ctx, db, userID, "")
	if err != nil {
		return PreferenceSettings{}, err
	}
	return PreferenceSettings{
		Preferences: preferences, TopicDefinitions: TopicDefinitions(), EmailAvailable: s.email != nil, EmailAddress: strings.TrimSpace(email),
		DigestTime: digestTime, DigestTimezone: digestTimezone, DigestConfigured: digestConfigured,
		Mutes: mutes,
	}, nil
}

// lockPreferenceSettings establishes one per-user serialization point for
// digest producers and preference updates, including for users who had no
// saved preference row before this transaction: the seed insert waits for a
// concurrent seed, and the row lock does not write a new row version.
func (s *Service) lockPreferenceSettings(ctx context.Context, db bun.IDB, userID string) (PreferenceSettings, error) {
	encoded, err := json.Marshal(DefaultPreferences())
	if err != nil {
		return PreferenceSettings{}, err
	}
	seed := &models.UserNotificationPreference{
		UserID: userID, PreferencesJSON: string(encoded), DigestTime: "09:00",
		DigestTimezone: "UTC", DigestConfigured: false, UpdatedAt: s.now(),
	}
	if _, err := db.NewInsert().Model(seed).On("CONFLICT (user_id) DO NOTHING").Exec(ctx); err != nil {
		return PreferenceSettings{}, fmt.Errorf("ensure notification preferences: %w", err)
	}
	var lockedUserID string
	if err := db.NewSelect().Model((*models.UserNotificationPreference)(nil)).Column("user_id").
		Where("user_id = ?", userID).For("NO KEY UPDATE").Scan(ctx, &lockedUserID); err != nil {
		return PreferenceSettings{}, fmt.Errorf("lock notification preferences: %w", err)
	}
	return s.getPreferenceSettings(ctx, db, userID)
}

func (s *Service) getPreferences(ctx context.Context, db bun.IDB, userID string) (Preferences, error) {
	preferences := DefaultPreferences()
	var row models.UserNotificationPreference
	err := db.NewSelect().Model(&row).Where("user_id = ?", userID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return preferences, nil
	}
	if err != nil {
		return nil, err
	}
	type storedChannelPreference struct {
		InApp          *bool          `json:"in_app"`
		Email          *bool          `json:"email"`
		EmailFrequency EmailFrequency `json:"email_frequency"`
	}
	var stored map[string]storedChannelPreference
	if err := json.Unmarshal([]byte(row.PreferencesJSON), &stored); err != nil {
		return nil, fmt.Errorf("decode notification preferences: %w", err)
	}
	for eventType, value := range stored {
		preference, allowed := preferences[eventType]
		if !allowed {
			continue
		}
		if value.InApp != nil {
			preference.InApp = *value.InApp
		}
		if value.EmailFrequency.valid() {
			preference.EmailFrequency = value.EmailFrequency
		} else if value.Email != nil {
			if *value.Email {
				preference.EmailFrequency = EmailFrequencyImmediate
			} else {
				preference.EmailFrequency = EmailFrequencyOff
			}
		}
		policy, _ := topicPolicyFor(eventType)
		if policy.definition.CriticalInApp {
			preference.InApp = true
		}
		if policy.definition.Transactional {
			preference.EmailFrequency = EmailFrequencyImmediate
		}
		preferences[eventType] = preference
	}
	return preferences, nil
}

func safeActions(actions []models.NotificationAction) []models.NotificationAction {
	safe := make([]models.NotificationAction, 0, min(len(actions), 3))
	for _, action := range actions {
		label := strings.TrimSpace(action.Label)
		href := strings.TrimSpace(action.Href)
		operation := strings.TrimSpace(action.Operation)
		targetID := strings.TrimSpace(action.TargetID)
		hasSafeHref := isSafeLocalNotificationHref(href)
		hasSafeOperation := operation == "retry_failed_publication" &&
			targetID != "" && len(targetID) <= 96
		if label == "" || len([]rune(label)) > 80 || (!hasSafeHref && !hasSafeOperation) {
			continue
		}
		if !hasSafeHref {
			href = ""
		}
		if !hasSafeOperation {
			operation = ""
			targetID = ""
		}
		kind := strings.TrimSpace(action.Kind)
		if kind != "primary" && kind != "secondary" {
			kind = "secondary"
		}
		safe = append(safe, models.NotificationAction{
			Label: label, Href: href, Kind: kind, Operation: operation, TargetID: targetID,
		})
		if len(safe) == 3 {
			break
		}
	}
	return safe
}

func isSafeLocalNotificationHref(href string) bool {
	if href == "" ||
		!strings.HasPrefix(href, "/") ||
		strings.HasPrefix(href, "//") ||
		strings.Contains(href, `\`) {
		return false
	}
	parsed, err := url.ParseRequestURI(href)
	return err == nil &&
		!parsed.IsAbs() &&
		parsed.Host == "" &&
		parsed.User == nil &&
		strings.HasPrefix(parsed.Path, "/")
}

func notificationActions(payloadJSON string) []models.NotificationAction {
	var payload struct {
		Actions []models.NotificationAction `json:"actions"`
	}
	if json.Unmarshal([]byte(payloadJSON), &payload) != nil {
		return nil
	}
	return safeActions(payload.Actions)
}

func (s *Service) UpdatePreferences(ctx context.Context, userID string, preferences Preferences) (Preferences, error) {
	current, err := s.GetPreferenceSettings(ctx, userID)
	if err != nil {
		return nil, err
	}
	settings, err := s.UpdatePreferenceSettings(ctx, MuteActor{UserID: userID}, PreferenceUpdate{
		Preferences: preferences, DigestTime: current.DigestTime, DigestTimezone: current.DigestTimezone,
	})
	return settings.Preferences, err
}

func (s *Service) UpdatePreferenceSettings(ctx context.Context, actor MuteActor, update PreferenceUpdate) (PreferenceSettings, error) {
	userID := strings.TrimSpace(actor.UserID)
	if strings.TrimSpace(actor.CredentialWorkspaceID) != "" {
		return PreferenceSettings{}, ErrMuteWorkspaceAccess
	}
	allowed := DefaultPreferences()
	clean := DefaultPreferences()
	for eventType, value := range update.Preferences {
		if _, ok := allowed[eventType]; !ok {
			return PreferenceSettings{}, fmt.Errorf("%w: unknown notification topic %q", ErrInvalidPreferences, eventType)
		}
		if !value.EmailFrequency.valid() {
			return PreferenceSettings{}, fmt.Errorf("%w: email frequency for %s is invalid", ErrInvalidPreferences, eventType)
		}
		policy, _ := topicPolicyFor(eventType)
		if policy.definition.CriticalInApp {
			if !value.InApp {
				return PreferenceSettings{}, fmt.Errorf("%w: in-app delivery for %s must remain immediate", ErrInvalidPreferences, eventType)
			}
		}
		if policy.definition.Transactional {
			if value.EmailFrequency != EmailFrequencyImmediate {
				return PreferenceSettings{}, fmt.Errorf("%w: transactional email for %s must remain immediate", ErrInvalidPreferences, eventType)
			}
		}
		clean[eventType] = value
	}
	if _, _, err := parseDigestTime(update.DigestTime); err != nil {
		return PreferenceSettings{}, err
	}
	if _, err := time.LoadLocation(strings.TrimSpace(update.DigestTimezone)); err != nil {
		return PreferenceSettings{}, fmt.Errorf("%w: digest timezone is invalid", ErrInvalidPreferences)
	}
	encoded, err := json.Marshal(clean)
	if err != nil {
		return PreferenceSettings{}, err
	}
	now := s.now()
	row := &models.UserNotificationPreference{
		UserID: userID, PreferencesJSON: string(encoded), DigestTime: strings.TrimSpace(update.DigestTime),
		DigestTimezone: strings.TrimSpace(update.DigestTimezone), DigestConfigured: true, UpdatedAt: now,
	}
	err = s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		if _, err := s.lockPreferenceSettings(ctx, tx, userID); err != nil {
			return err
		}
		if _, err := tx.NewInsert().Model(row).
			On("CONFLICT (user_id) DO UPDATE").
			Set("preferences_json = EXCLUDED.preferences_json").
			Set("digest_time = EXCLUDED.digest_time").
			Set("digest_timezone = EXCLUDED.digest_timezone").
			Set("digest_configured = EXCLUDED.digest_configured").
			Set("updated_at = EXCLUDED.updated_at").
			Exec(ctx); err != nil {
			return err
		}
		return s.reschedulePendingDigests(ctx, tx, userID, clean, update.DigestTime, update.DigestTimezone)
	})
	if err != nil {
		return PreferenceSettings{}, err
	}
	return s.GetPreferenceSettings(ctx, userID)
}

func (s *Service) reschedulePendingDigests(
	ctx context.Context,
	db bun.IDB,
	userID string,
	preferences Preferences,
	digestTime string,
	digestTimezone string,
) error {
	dailyTypes := dailyEmailTypes(preferences)
	pendingDelete := db.NewDelete().Model((*models.UserNotificationDigestItem)(nil)).
		Where("user_id = ? AND delivered_at IS NULL AND delivery_id = ''", userID)
	if len(dailyTypes) == 0 {
		_, err := pendingDelete.Exec(ctx)
		return err
	}
	if _, err := pendingDelete.Where("type NOT IN (?)", bun.List(dailyTypes)).Exec(ctx); err != nil {
		return fmt.Errorf("discard disabled notification digest items: %w", err)
	}
	count, err := db.NewSelect().Model((*models.UserNotificationDigestItem)(nil)).
		Where("user_id = ? AND delivered_at IS NULL AND delivery_id = ''", userID).
		Where("type IN (?)", bun.List(dailyTypes)).Count(ctx)
	if err != nil || count == 0 {
		return err
	}
	windowAt, err := nextDigestWindow(s.now(), digestTime, digestTimezone)
	if err != nil {
		return err
	}
	if _, err = db.NewUpdate().Model((*models.UserNotificationDigestItem)(nil)).
		Set("delivery_window_at = ?", windowAt).
		Where("user_id = ? AND delivered_at IS NULL AND delivery_id = ''", userID).
		Where("type IN (?)", bun.List(dailyTypes)).Exec(ctx); err != nil {
		return fmt.Errorf("reschedule notification digest items: %w", err)
	}
	return s.enqueueDigestJobWithDB(ctx, db, userID, windowAt)
}

func dailyEmailTypes(preferences Preferences) []string {
	types := make([]string, 0, len(preferences))
	for eventType, preference := range preferences {
		if preference.EmailFrequency == EmailFrequencyDaily {
			types = append(types, eventType)
		}
	}
	return types
}
