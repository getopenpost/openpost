package handlers

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/services/aiusage"
	analyticsservice "github.com/openpost/backend/internal/services/analytics"
	"github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/entitlements"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationbuilder"
	"github.com/openpost/backend/internal/services/trackedlinks"
	"github.com/openpost/backend/internal/services/workflows"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

type workflowActions struct {
	engagement   *engagement.Service
	publications *PublicationHandler
	builds       *PublicationBuildHandler
	analytics    *analyticsservice.Service
	links        *trackedlinks.Service
}

func (a workflowActions) Execute(ctx context.Context, input workflows.EffectRequest) (workflows.EffectResult, error) {
	ctx = workspaceaccess.WithStoredAuthority(ctx, input.Authority)

	level := workspaceaccess.LevelAdminister
	if input.Kind == workflows.KindApproval {
		level = workspaceaccess.LevelApprove
	}
	decision, err := workspaceaccess.NewAuthorizer(a.publications.db).AuthorizeStored(ctx, input.Authority, level)
	if err != nil || !decision.Allowed {
		return workflows.EffectResult{}, workflows.ErrAccess
	}
	actor := input.Authority.WorkActor()
	actor.Origin = publicationauth.OriginWorker
	ctx = publicationauth.WithActor(middleware.WithActor(ctx, actor), actor)
	if input.Test && input.Kind != workflows.KindBuild {
		return workflows.EffectResult{}, errors.New("use a workflow run to test publication actions")
	}
	var output map[string]any
	switch input.Kind {
	case workflows.KindDraft:
		output, err = a.draft(ctx, input)
	case workflows.KindBuild:
		return a.build(ctx, input)
	case workflows.KindApproval:
		output, err = a.approval(ctx, input)
	case workflows.KindSchedule:
		output, err = a.schedule(ctx, input)
	case workflows.KindCommentReply, workflows.KindPrivateReply, workflows.KindCommentHandoff:
		return a.commentReply(ctx, input)
	case workflows.KindReply:
		output, err = a.reply(ctx, input)
	case workflows.KindMetrics:
		output, err = a.metrics(ctx, input)
	case workflows.KindCreateLink:
		output, err = a.createLink(ctx, input)
	case workflows.KindLinkReport:
		output, err = a.linkReport(ctx, input)
	default:
		err = errors.New("this native workflow action is unavailable")
	}
	return workflows.EffectResult{Output: output}, err
}
func workflowText(inputs map[string]any, key string) string {
	value, _ := inputs[key].(string)
	return value
}
func workflowInt(inputs map[string]any, key string) (int, error) {
	switch value := inputs[key].(type) {
	case float64:
		if value != float64(int(value)) {
			return 0, errors.New("expected a whole number")
		}
		return int(value), nil
	case int:
		return value, nil
	case string:
		return strconv.Atoi(value)
	}
	return 0, fmt.Errorf("configure %s", key)
}
func workflowAccounts(inputs map[string]any) []string {
	switch value := inputs["account_ids"].(type) {
	case []string:
		return value
	case []any:
		var ids []string
		for _, id := range value {
			if text, ok := id.(string); ok {
				ids = append(ids, text)
			}
		}
		return ids
	case string:
		var ids []string
		for _, id := range strings.Split(value, ",") {
			if strings.TrimSpace(id) != "" {
				ids = append(ids, strings.TrimSpace(id))
			}
		}
		return ids
	}
	return nil
}
func workflowReceipt(input workflows.EffectRequest, operation string) idempotency.Request {
	return idempotency.Request{PrincipalID: "user:" + input.Authority.UserID, WorkspaceID: input.Authority.WorkspaceID, OperationID: "workflow-" + operation, Key: input.RunID + ":" + input.StepID, HTTPStatus: 200, ExpiresAt: input.ExpiresAt}
}
func (a workflowActions) draft(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	commands := a.publications.publicationApplication()
	draft := workflowDraftInput{CreatePublicationBody: CreatePublicationBody{
		WorkspaceID: input.Authority.WorkspaceID,
		Metadata:    map[string]any{"workflow_run_id": input.RunID, "workflow_step_id": input.StepID},
	}}
	if _, copyPost := input.Inputs["source_publication_id"]; copyPost {
		revision, err := workflowInt(input.Inputs, "source_revision")
		if err != nil || revision < 1 {
			return nil, workflows.ErrInvalid
		}
		draft.Source = &workflowPostSource{ID: workflowText(input.Inputs, "source_publication_id"), Revision: revision}
	} else {
		draft.Title = workflowText(input.Inputs, "title")
		draft.SourceText = workflowText(input.Inputs, "text")
		draft.SourceURL = workflowText(input.Inputs, "url")
		draft.SocialAccountIDs = workflowAccounts(input.Inputs)
		draft.SocialSetID = workflowText(input.Inputs, "social_set_id")
		draft.CreationPreset = "post"
		draft.ContentProfile = "text"
	}
	publication, err := commands.CreateFromWorkflow(ctx, input.Authority.UserID, draft, workflowReceipt(input, "create-draft"))
	if err != nil {
		return nil, err
	}
	return workflowPublicationOutput(publication), nil
}
func workflowPublicationOutput(publication PublicationResponse) map[string]any {
	return map[string]any{"id": publication.ID, "revision": publication.Revision, "text": publication.SourceText, "title": publication.Title, "status": publication.Status}
}
func (a workflowActions) approval(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	publication, err := a.publications.publicationApplication().Get(ctx, input.Authority.UserID, workflowText(input.Inputs, "publication_id"))
	if err != nil {
		return nil, err
	}
	if publication.WorkspaceID != input.Authority.WorkspaceID {
		return nil, workflows.ErrAccess
	}
	if revision, exists := input.Inputs["revision"]; exists {
		expected, err := workflowInt(map[string]any{"revision": revision}, "revision")
		if err != nil {
			return nil, err
		}
		if publication.Revision != expected {
			return nil, workflows.ErrPostRevision
		}
	}
	if publication.Status != "draft" {
		return nil, fmt.Errorf("%w: only a draft post can be approved", workflows.ErrInvalid)
	}
	return map[string]any{"publication_id": publication.ID, "revision": publication.Revision, "text": publication.SourceText, "title": publication.Title, "approved": input.Inputs["revision"] != nil}, nil
}
func (a workflowActions) schedule(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	id := workflowText(input.Inputs, "publication_id")
	revision, err := workflowInt(input.Inputs, "revision")
	if err != nil {
		return nil, err
	}
	runAt, err := time.Parse(time.RFC3339Nano, workflowText(input.Inputs, "scheduled_at"))
	if err != nil {
		return nil, errors.New("choose a valid schedule delay")
	}
	commands := a.publications.publicationApplication()
	receipt := workflowReceipt(input, "schedule")
	_, receipt, err = commands.prepareEnqueueIdempotency(ctx, input.Authority.UserID, id, revision+1, providerreadiness.ExecutionIntentProduction, receipt)
	if err != nil {
		return nil, err
	}
	replay, found, err := idempotency.Replay[publicationEnqueueResult](ctx, a.publications.db, receipt)
	if err != nil {
		return nil, err
	}
	if found {
		return workflowScheduleOutput(id, runAt, replay.Value), nil
	}
	updated, _, err := commands.UpdateIdempotent(ctx, input.Authority.UserID, id, PublicationUpdateBody{ExpectedRevision: revision, ScheduledAt: &runAt}, workflowReceipt(input, "schedule-time"))
	if err != nil {
		return nil, err
	}
	queued, _, err := commands.ScheduleIdempotent(ctx, input.Authority.UserID, id, updated.Revision, providerreadiness.ExecutionIntentProduction, receipt)
	if err != nil {
		return nil, err
	}
	return workflowScheduleOutput(id, runAt, queued), nil
}
func workflowScheduleOutput(id string, runAt time.Time, queued publicationEnqueueResult) map[string]any {
	return map[string]any{"publication_id": id, "job_id": queued.JobID, "scheduled_at": runAt.Format(time.RFC3339), "status": "scheduled", "renditions": queued.Renditions}
}

func (a workflowActions) reply(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	rendition, publication, err := a.publications.loadRenditionWithPublicationForEdit(ctx, workflowText(input.Inputs, "rendition_id"), input.Authority.UserID)
	if err != nil {
		return nil, err
	}
	if publication.WorkspaceID != input.Authority.WorkspaceID {
		return nil, workflows.ErrAccess
	}
	runAt, err := time.Parse(time.RFC3339Nano, workflowText(input.Inputs, "run_at"))
	if err != nil {
		return nil, errors.New("reply time is unavailable")
	}
	body := workflowText(input.Inputs, "text")
	if strings.TrimSpace(body) == "" {
		return nil, errors.New("enter reply text")
	}
	receipt := workflowReceipt(input, "reply")
	jobID, err := a.publications.queueRenditionReplyCommand(ctx, rendition, publication, body, "", nil, nil, runAt, &receipt)
	if err != nil {
		return nil, err
	}
	return map[string]any{"rendition_id": rendition.ID, "job_id": jobID, "status": "queued"}, nil
}
func (a workflowActions) metrics(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	if a.analytics == nil {
		return nil, errors.New("analytics is unavailable")
	}
	maxAge := 60
	if _, exists := input.Inputs["max_age_minutes"]; exists {
		value, err := workflowInt(input.Inputs, "max_age_minutes")
		if err != nil || value < 1 || value > 1440 {
			return nil, errors.New("metric age must be between 1 minute and 24 hours")
		}
		maxAge = value
	}
	observed, err := a.analytics.ObserveContent(ctx, input.Authority.WorkspaceID, workflowText(input.Inputs, "rendition_id"), time.Duration(maxAge)*time.Minute)
	if err != nil {
		return nil, err
	}
	result := map[string]any{"observed_at": observed.ObservedAt.Format(time.RFC3339), "metadata": observed.Metadata}
	for key, value := range observed.Values {
		result[key] = value
	}
	return result, nil
}

// buildTurnWait is when a step asks again for a free place to build in. One
// build takes about a minute.
const buildTurnWait = 20 * time.Second

func (a workflowActions) failedBuild(ctx context.Context, input workflows.EffectRequest, build publicationbuilder.Build) (workflows.EffectResult, error) {
	if build.ErrorCode == aiusage.AllowanceCode || build.ErrorCode == aiusage.AllowanceBusyCode {
		plan, err := entitlements.ResolveAIPlan(ctx, a.builds.db, "", input.Authority.WorkspaceID, time.Now())
		if err != nil {
			return workflows.EffectResult{}, err
		}
		if input.ResumeAfterAllowance && plan.USD > 0 {
			_, err := a.builds.application.Retry(ctx, input.Authority.UserID, build.ID)
			if errors.Is(err, publicationbuilder.ErrTooManyActiveBuilds) {
				// The reason stays, so the next look resumes this build as well.
				return workflows.EffectResult{Pending: true, RetryAfter: buildTurnWait, Output: map[string]any{"build_id": build.ID, "reason": aiusage.AllowanceCode}}, nil
			}
			if err != nil {
				return workflows.EffectResult{}, err
			}
			return workflows.EffectResult{Pending: true, Output: map[string]any{"build_id": build.ID}}, nil
		}
		if build.ErrorCode == aiusage.AllowanceBusyCode {
			return workflows.EffectResult{}, aiusage.Busy(time.Now())
		}
		return workflows.EffectResult{}, &aiusage.Exhausted{Reset: plan.Reset, Trial: plan.Trial}
	}
	message := build.ErrorMessage
	if message == "" {
		message = "the AI build did not finish"
		if build.State == publicationbuilder.BuildStateCancelled {
			message = "the AI build was cancelled"
		}
	}
	return workflows.EffectResult{Output: map[string]any{
		"build_id": build.ID, "state": build.State, "phase": build.Phase,
		"error_code": build.ErrorCode, "error_message": message,
	}}, errors.New(message)
}

func (a workflowActions) build(ctx context.Context, input workflows.EffectRequest) (workflows.EffectResult, error) {
	if a.builds == nil || a.builds.application == nil {
		return workflows.EffectResult{}, errors.New("configure an AI provider before using Build draft")
	}
	key := publicationbuilder.WorkflowBuildKey(input.RunID, input.StepID)
	build, found, err := a.builds.application.FindByKey(ctx, input.Authority.WorkspaceID, input.Authority.UserID, key)
	if err != nil {
		return workflows.EffectResult{}, err
	}
	if !found {
		body := CreatePublicationBuildBody{WorkspaceID: input.Authority.WorkspaceID, Idea: publicationbuilder.FitIdea(workflowText(input.Inputs, "text")), AccountIDs: workflowAccounts(input.Inputs), SocialSetID: workflowText(input.Inputs, "social_set_id"), Direction: publicationbuilder.DirectionInput{Instructions: strings.TrimSpace(workflowText(input.Inputs, "instructions"))}}
		destinations, err := a.builds.preparePublicationBuildDestinations(ctx, body.WorkspaceID, body)
		if err != nil {
			return workflows.EffectResult{}, err
		}
		build, _, err = a.builds.application.Enqueue(ctx, publicationbuilder.CreateBuildRequest{WorkspaceID: body.WorkspaceID, CreatedByID: input.Authority.UserID, IdempotencyKey: key, Authority: input.Authority, Input: publicationbuilder.BuildInput{Idea: body.Idea, Destinations: destinations, Direction: body.Direction, DestinationPolicy: publicationbuilder.DestinationPolicyRequireAll}, SocialSetID: body.SocialSetID})
		if errors.Is(err, publicationbuilder.ErrTooManyActiveBuilds) {
			return workflows.EffectResult{Pending: true, RetryAfter: buildTurnWait}, nil
		}
		if err != nil {
			return workflows.EffectResult{}, err
		}
	}
	switch build.State {
	case publicationbuilder.BuildStateQueued, publicationbuilder.BuildStateBuilding:
		return workflows.EffectResult{Pending: true, Output: map[string]any{"build_id": build.ID, "phase": build.Phase}}, nil
	case publicationbuilder.BuildStateReady:
		if input.Test {
			return workflows.EffectResult{Output: workflowBuildTestOutput(build)}, nil
		}
		build, err = a.builds.application.Commit(ctx, input.Authority.UserID, build.ID, a.publications.BuilderApplication())
		if err != nil {
			return workflows.EffectResult{}, err
		}
	case publicationbuilder.BuildStateFailed, publicationbuilder.BuildStateCancelled:
		return a.failedBuild(ctx, input, build)
	}
	publication, err := a.publications.publicationApplication().Get(ctx, input.Authority.UserID, build.PublicationID)
	if err != nil {
		return workflows.EffectResult{}, err
	}
	output := workflowPublicationOutput(publication)
	output["build_id"] = build.ID
	return workflows.EffectResult{Output: output}, nil
}

// workflowBuildTestOutput shows a node test the posts Builder wrote, one per
// destination, without committing the build to a draft.
func workflowBuildTestOutput(build publicationbuilder.Build) map[string]any {
	posts := []any{}
	skipped := []any{}
	canonical := ""
	if build.Result != nil {
		canonical = build.Result.CanonicalText
		for _, destination := range build.Result.Destinations {
			segments := []any{}
			for _, segment := range destination.Segments {
				segments = append(segments, segment.Body)
			}
			posts = append(posts, map[string]any{"account_id": destination.AccountID, "platform": destination.Platform, "segments": segments, "warnings": destination.Warnings})
		}
		for _, item := range build.Result.Skipped {
			skipped = append(skipped, map[string]any{"account_id": item.AccountID, "platform": item.Platform, "reason": item.Reason})
		}
	}
	return map[string]any{"build_id": build.ID, "state": build.State, "test": true, "text": canonical, "posts": posts, "skipped": skipped}
}

func (a workflowActions) commentReply(ctx context.Context, in workflows.EffectRequest) (workflows.EffectResult, error) {
	if a.engagement == nil {
		return workflows.EffectResult{}, errors.New("comment reply automation is unavailable")
	}
	approve, _ := in.Inputs["approved"].(bool)
	channel := workflowText(in.Inputs, "channel")
	if channel == "" {
		channel = "public"
	}
	delivery := workflowText(in.Inputs, "delivery")
	body := workflowText(in.Inputs, "text")
	if in.Kind == workflows.KindPrivateReply {
		channel = "private"
	}
	if in.Kind == workflows.KindCommentHandoff {
		delivery = "handoff"
		channel = "public"
		body = "NEEDS_HUMAN"
	}
	reply, err := a.engagement.AdvanceAutomationReply(ctx, engagement.AutomationReplyRequest{Authority: in.Authority, WorkflowID: workflowText(in.Inputs, "workflow_id"), RunID: in.RunID, StepID: in.StepID, ItemID: workflowText(in.Inputs, "engagement_id"), Channel: channel, Body: body, Delivery: delivery, Approve: approve})
	if err != nil {
		return workflows.EffectResult{}, err
	}
	if reply.State == "failed" {
		return workflows.EffectResult{}, errors.New("reply delivery failed; inspect the Inbox receipt before retrying")
	}
	return workflows.EffectResult{Stop: reply.State == "skipped" || reply.State == "cancelled", Review: reply.State == "awaiting_review", Pending: reply.State == "sending" || reply.State == "ready", Output: map[string]any{"engagement_id": reply.ItemID, "status": reply.State, "text": reply.Body, "channel": reply.Channel, "job_id": reply.JobID}}, nil
}
func NewWorkflowActionsWithEngagement(publications *PublicationHandler, builds *PublicationBuildHandler, analytics *analyticsservice.Service, inbox *engagement.Service, links ...trackedlinks.Config) workflows.Actions {
	actions := workflowActions{publications: publications, builds: builds, analytics: analytics, engagement: inbox}
	if len(links) > 0 {
		actions.links = trackedlinks.NewService(publications.db, links[0])
	}
	return actions
}

// createLink creates one link and leaves every post unchanged. A later step
// uses the short URL only where the author references it.
func (a workflowActions) createLink(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	if a.links == nil {
		return nil, errors.New("tracked links are unavailable")
	}
	tags := []string{}
	for tag := range strings.SplitSeq(workflowText(input.Inputs, "tags"), ",") {
		if tag = strings.TrimSpace(tag); tag != "" {
			tags = append(tags, tag)
		}
	}
	links, err := a.links.Create(ctx, input.Authority.WorkspaceID, input.Authority.UserID, "workflow:"+input.RunID+":"+input.StepID, []trackedlinks.TrackedLinkInput{{
		Destination: workflowText(input.Inputs, "destination"), Domain: workflowText(input.Inputs, "domain"), Slug: workflowText(input.Inputs, "slug"),
		Title: workflowText(input.Inputs, "title"), Campaign: workflowText(input.Inputs, "campaign"), Tags: tags, ExpiresAt: workflowText(input.Inputs, "expires_at"),
	}})
	if err != nil {
		return nil, err
	}
	link := links[0]
	return map[string]any{"id": link.ID, "short_url": link.ShortURL, "destination": link.Destination, "domain": link.Domain, "slug": link.Slug, "status": link.Status}, nil
}

func (a workflowActions) linkReport(ctx context.Context, input workflows.EffectRequest) (map[string]any, error) {
	days := 30
	if value, exists := input.Inputs["days"]; exists && value != nil && value != "" {
		var err error
		if days, err = workflowInt(input.Inputs, "days"); err != nil {
			return nil, errors.New("choose 7, 30, 90 or 365 days")
		}
	}
	report, err := trackedlinks.Report(ctx, a.publications.db, trackedlinks.ReportFilter{Actor: middleware.Actor(ctx), WorkspaceID: input.Authority.WorkspaceID, LinkID: workflowText(input.Inputs, "link_id"), PublicationID: workflowText(input.Inputs, "publication_id"), Days: days})
	switch {
	case errors.Is(err, trackedlinks.ErrNotFound):
		return nil, errors.New("link or post not found")
	case errors.Is(err, trackedlinks.ErrInvalid):
		return nil, errors.New("choose a link or a post, not both, and 7, 30, 90 or 365 days")
	case err != nil:
		return nil, err
	}
	return map[string]any{"clicks": report.Clicks, "partial": report.Partial, "days": report.Days, "updated_at": report.UpdatedAt.Format(time.RFC3339), "daily": report.Daily, "breakdowns": report.Breakdowns}, nil
}
func (a workflowActions) StopReplies(ctx context.Context, authority workspaceaccess.StoredAuthority, workflowID, runID string) error {
	if a.engagement == nil {
		return nil
	}
	return a.engagement.StopWorkflowReplies(ctx, authority, workflowID, runID)
}
func (a workflowActions) ValidateCommentSource(ctx context.Context, authority workspaceaccess.StoredAuthority, source workflows.Source, steps []workflows.Step) error {
	if a.engagement == nil {
		return errors.New("comment reply automation is unavailable")
	}
	private := false
	var inspect func([]workflows.Step)
	inspect = func(steps []workflows.Step) {
		for _, step := range steps {
			if step.Kind == workflows.KindPrivateReply || (step.Kind == workflows.KindCommentReply && step.Inputs["channel"].Literal == "private") {
				private = true
			}
			for _, branch := range step.Branches() {
				inspect(branch)
			}
		}
	}
	inspect(steps)
	for _, id := range source.AccountIDs {
		if err := a.engagement.CheckAutomationAccount(ctx, authority, id, private); err != nil {
			return err
		}
	}
	return nil
}
