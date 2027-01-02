// Package workflows owns authored workflows, source admission and resumable runs.
// Native publication effects are delegated to their existing application owners.
package workflows

import (
	"context"
	"errors"
	"time"

	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const (
	maxWorkflows       = 100
	maxActiveRuns      = 1000
	SchemaVersion      = 1
	MaxSteps           = 40
	MaxDepth           = 4
	MaxTextBytes       = 20000
	MaxRunAge          = 30 * 24 * time.Hour
	SourceInterval     = 5 * time.Minute
	StateQueued        = "queued"
	StateRunning       = "running"
	StateWaiting       = "waiting"
	StateApproval      = "awaiting_approval"
	StateSucceeded     = "succeeded"
	StateSkipped       = "skipped"
	StateFailed        = "failed"
	StateCancelled     = "cancelled"
	ModeTest           = "test"
	ModeLive           = "live"
	ModePreview        = "preview"
	KindDraft          = "create_draft"
	KindBuild          = "build_draft"
	KindApproval       = "approval"
	KindSchedule       = "schedule"
	KindReply          = "reply"
	KindCommentReply   = "comment_reply"
	KindPrivateReply   = "private_comment_reply"
	KindCommentHandoff = "comment_handoff"
	KindWait           = "wait"
	KindCondition      = "condition"
	KindMetrics        = "metrics"
	KindHTTP           = "http_request"
	KindCode           = "code"
	KindAIText         = "ai_text"
	KindAIRouter       = "ai_router"
	KindAIDecision     = "ai_decision"
	KindFields         = "set_fields"
	KindText           = "text"
	KindJSON           = "parse_json"
	KindFilter         = "list_filter"
	KindSort           = "list_sort"
	KindLimit          = "list_limit"
	KindMerge          = "merge"
	KindDate           = "date"
	KindURL            = "tracking_link"
	KindCreateLink     = "create_tracked_link"
	KindLinkReport     = "link_report"
	KindFeed           = "read_feed"
)

// ReminderLead is the time before expiry when approval reminders begin.
const ReminderLead = 72 * time.Hour

var activeRunStates = []string{StateQueued, StateRunning, StateWaiting, StateApproval}

var (
	ErrNotFound     = errors.New("workflow not found")
	ErrConflict     = errors.New("workflow changed; reload before saving")
	ErrPostRevision = errors.New("the post changed; refresh the post and review its current revision before approving")
	ErrAccess       = errors.New("workspace access no longer permits this workflow")
	ErrInvalid      = errors.New("invalid workflow")
	ErrSizeLimit    = errors.New("workflow data size limit exceeded")
	ErrState        = errors.New("workflow run is no longer in the expected state")
	ErrCancelled    = errors.New("run cancelled before the next action")
)

type WorkflowDefinition struct {
	Schema int    `json:"schema" minimum:"1" maximum:"1"`
	Source Source `json:"source"`
	Steps  []Step `json:"steps" maxItems:"40"`
}

type WorkflowSource struct {
	PostScope          string   `json:"post_scope,omitempty" enum:"all,selected"`
	Priority           int      `json:"priority,omitempty" minimum:"0" maximum:"100"`
	Keywords           []string `json:"keywords,omitempty" maxItems:"20"`
	ExcludedKeywords   []string `json:"excluded_keywords,omitempty" maxItems:"20"`
	MatchMode          string   `json:"match_mode,omitempty" enum:"word,exact,contains"`
	RenditionIDs       []string `json:"rendition_ids,omitempty" maxItems:"50"`
	PostIDs            []string `json:"post_ids,omitempty" maxItems:"50"`
	TopLevelOnly       bool     `json:"top_level_only,omitempty"`
	DailyLimit         int      `json:"daily_limit,omitempty" minimum:"0" maximum:"1000"`
	IntervalMinutes    int      `json:"interval_minutes,omitempty" minimum:"0" maximum:"43200"`
	Kind               string   `json:"kind" enum:"manual,github_release,rss,rendition_published,interval,publication_created,rendition_failed,comment_received"`
	Repository         string   `json:"repository,omitempty" maxLength:"200"`
	URL                string   `json:"url,omitempty" maxLength:"2048"`
	ConnectionID       string   `json:"connection_id,omitempty"`
	IncludePrereleases bool     `json:"include_prereleases,omitempty"`
	AccountIDs         []string `json:"account_ids,omitempty" maxItems:"50"`
}

// A whole-value reference preserves its type. Text values may contain field
// tokens such as {{source.title}}; these interpolate strings, never execute code.
type WorkflowValue struct {
	Literal   any    `json:"literal,omitempty"`
	Reference string `json:"reference,omitempty" maxLength:"200"`
}

type WorkflowRoute struct {
	ID          string `json:"id" maxLength:"64"`
	Label       string `json:"label" maxLength:"60"`
	Description string `json:"description" maxLength:"900"`
	Steps       []Step `json:"steps,omitempty" maxItems:"40"`
}

type WorkflowStep struct {
	Routes             []WorkflowRoute  `json:"routes,omitempty" minItems:"2" maxItems:"12"`
	MinimumProbability *float64         `json:"minimum_probability,omitempty" exclusiveMinimum:"0" maximum:"1"`
	MinimumMargin      *float64         `json:"minimum_margin,omitempty" minimum:"0" exclusiveMaximum:"1"`
	Fallback           string           `json:"fallback,omitempty" enum:"skip,review,fallback_branch"`
	FallbackSteps      []Step           `json:"fallback_steps,omitempty" maxItems:"40"`
	ID                 string           `json:"id" maxLength:"64"`
	Kind               string           `json:"kind" enum:"create_draft,build_draft,approval,schedule,reply,comment_reply,private_comment_reply,comment_handoff,wait,condition,metrics,http_request,code,ai_text,ai_decision,ai_router,set_fields,text,parse_json,list_filter,list_sort,list_limit,merge,date,tracking_link,create_tracked_link,link_report,read_feed"`
	Name               string           `json:"name" maxLength:"100"`
	Inputs             map[string]Value `json:"inputs"`
	Then               []Step           `json:"then,omitempty" maxItems:"40"`
	Else               []Step           `json:"else,omitempty" maxItems:"40"`
}

type Workflow struct {
	HasCommentReplies bool             `json:"has_comment_replies,omitempty"`
	ID                string           `json:"id"`
	WorkspaceID       string           `json:"workspace_id"`
	Name              string           `json:"name"`
	Description       string           `json:"description"`
	Revision          int              `json:"revision"`
	PublishedRevision int              `json:"published_revision"`
	Enabled           bool             `json:"enabled"`
	Definition        Definition       `json:"definition"`
	SourceError       string           `json:"source_error,omitempty"`
	LastCheckedAt     *time.Time       `json:"last_checked_at,omitempty"`
	LastRun           *WorkflowLastRun `json:"last_run,omitempty" doc:"The latest live run, included in workflow lists"`
	CreatedAt         time.Time        `json:"created_at"`
	UpdatedAt         time.Time        `json:"updated_at"`
}

// WorkflowLastRun is the health of a workflow's latest live run.
type WorkflowLastRun struct {
	ID        string    `json:"id"`
	State     string    `json:"state"`
	CreatedAt time.Time `json:"created_at"`
}

type WorkflowSaveRequest struct {
	IdempotencyKey   string     `json:"-"`
	Name             string     `json:"name" minLength:"1" maxLength:"100"`
	Description      string     `json:"description" maxLength:"500"`
	ExpectedRevision int        `json:"expected_revision" minimum:"0"`
	Definition       Definition `json:"definition"`
}

type WorkflowRun struct {
	ID               string         `json:"id"`
	WorkflowID       string         `json:"workflow_id"`
	WorkspaceID      string         `json:"workspace_id"`
	WorkflowName     string         `json:"workflow_name"`
	WorkflowRevision int            `json:"workflow_revision"`
	Mode             string         `json:"mode"`
	State            string         `json:"state"`
	Revision         int            `json:"revision"`
	Definition       Definition     `json:"definition"`
	Source           map[string]any `json:"source"`
	Steps            []StepResult   `json:"steps"`
	CurrentStepID    string         `json:"current_step_id,omitempty"`
	Error            string         `json:"error,omitempty"`
	WakeAt           *time.Time     `json:"wake_at,omitempty"`
	CreatedAt        time.Time      `json:"created_at"`
	UpdatedAt        time.Time      `json:"updated_at"`
}

type WorkflowStepResult struct {
	StepID      string         `json:"step_id"`
	Kind        string         `json:"kind"`
	Name        string         `json:"name"`
	State       string         `json:"state"`
	Inputs      map[string]any `json:"inputs"`
	Output      map[string]any `json:"output"`
	Error       string         `json:"error,omitempty"`
	StartedAt   time.Time      `json:"started_at"`
	CompletedAt *time.Time     `json:"completed_at,omitempty"`
}

type WorkflowConnection struct {
	Host       string    `json:"host,omitempty"`
	HeaderName string    `json:"header_name,omitempty"`
	ID         string    `json:"id"`
	Name       string    `json:"name"`
	Kind       string    `json:"kind"`
	CreatedAt  time.Time `json:"created_at"`
}

type EffectRequest struct {
	ResumeAfterAllowance bool
	Kind                 string
	Inputs               map[string]any
	Authority            workspaceaccess.StoredAuthority
	WorkflowID           string
	RunID                string
	StepID               string
	// Previous is what this step returned when it last asked to be repeated.
	Previous  map[string]any
	ExpiresAt time.Time
	// Test asks the owner for a result the author can inspect without creating
	// or changing posts. Only node tests set it.
	Test bool
}

type EffectResult struct {
	// Stop ends the run here without failing it, because the step had nothing
	// left to act on. The step is shown as skipped.
	Stop   bool
	Review bool
	Output map[string]any
	// Pending returns control to the database queue while a native durable
	// operation finishes. Repeating the effect uses the same run/step identity.
	Pending bool
	// RetryAfter is when to repeat a pending effect that will not be done in
	// seconds. Zero repeats it soon.
	RetryAfter time.Duration
}

type Actions interface {
	Execute(context.Context, EffectRequest) (EffectResult, error)
}

type Definition = WorkflowDefinition

type Source = WorkflowSource

type Value = WorkflowValue

type Step = WorkflowStep

type SaveRequest = WorkflowSaveRequest

type Run = WorkflowRun

type StepResult = WorkflowStepResult

type Connection = WorkflowConnection

// Secret values are write-only. Credentials are bound to one HTTPS host.
type WorkflowCredentialRequest struct {
	IdempotencyKey string `json:"-"`
	Name           string `json:"name" minLength:"1" maxLength:"100"`
	Kind           string `json:"kind,omitempty" enum:"github,bearer,header,basic"`
	Token          string `json:"token" minLength:"1" maxLength:"4000"`
	Host           string `json:"host,omitempty" maxLength:"253"`
	HeaderName     string `json:"header_name,omitempty" maxLength:"100"`
}

// ReplyStopper takes back what a cancelled run, or every run of a workflow,
// still has in the queue. It works in the transaction that cancels the runs,
// which holds the organization lock. Whoever cancels them has been authorized.
type ReplyStopper interface {
	StopReplies(ctx context.Context, tx bun.IDB, workspaceID, workflowID, runID string) error
}

// EffectFollower finds what a failed run already handed over in the step that a
// retry begins with. The retry follows it, as a step that waits, instead of
// doing it again. It answers nil when nothing is under way or done.
type EffectFollower interface {
	FollowEffect(context.Context, EffectRequest) (map[string]any, error)
}
type SourceValidator interface {
	ValidateSource(context.Context, workspaceaccess.StoredAuthority, Source, []Step) error
}

func isCommentReply(kind string) bool {
	return kind == KindCommentReply || kind == KindPrivateReply
}

func isCommentAction(kind string) bool {
	return isCommentReply(kind) || kind == KindCommentHandoff
}
