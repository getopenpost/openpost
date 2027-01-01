package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/outgoing"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/services/publicationtracking"
	repostservice "github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/settingx"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

func providerReadinessExecutionIntent(
	ctx context.Context,
	db *bun.DB,
	raw string,
) (providerreadiness.ExecutionIntent, error) {
	switch providerreadiness.ExecutionIntent(strings.TrimSpace(raw)) {
	case "", providerreadiness.ExecutionIntentProduction:
		return providerreadiness.ExecutionIntentProduction, nil
	case providerreadiness.ExecutionIntentCertificationTest:
		if err := requireUnscopedInstanceAdmin(ctx, db); err != nil {
			return "", err
		}
		return providerreadiness.ExecutionIntentCertificationTest, nil
	default:
		return "", huma.Error400BadRequest("invalid provider readiness execution intent")
	}
}

func normalizedReadinessIntent(intents []providerreadiness.ExecutionIntent) providerreadiness.ExecutionIntent {
	if len(intents) > 0 && intents[0] == providerreadiness.ExecutionIntentCertificationTest {
		return providerreadiness.ExecutionIntentCertificationTest
	}
	return providerreadiness.ExecutionIntentProduction
}

func (h *PublicationHandler) validatePublicationByID(ctx context.Context, publicationID string) ([]capabilities.ValidationIssue, error) {
	if err := h.refreshPublicationPublicMedia(ctx, publicationID); err != nil {
		return nil, err
	}
	snapshot, err := h.loadPublicationValidationSnapshotWithDB(ctx, h.db, publicationID)
	if err != nil {
		return nil, err
	}
	issues := validatePublicationSnapshot(snapshot)
	return append(issues, h.validateDynamicPublicationCapabilities(ctx, snapshot)...), nil
}

func (h *PublicationHandler) refreshPublicationPublicMedia(ctx context.Context, publicationID string) error {
	if h.publicMedia == nil {
		return nil
	}
	var media []models.MediaAttachment
	if err := h.db.NewSelect().
		TableExpr("media_attachments AS m").
		ColumnExpr("DISTINCT m.*").
		Join("JOIN rendition_media AS rm ON rm.media_id = m.id").
		Join("JOIN renditions AS r ON r.id = rm.rendition_id").
		Join("JOIN social_accounts AS a ON a.id = r.social_account_id AND a.publishing_connection_id IS NULL").
		Where("r.publication_id = ?", publicationID).
		Scan(ctx, &media); err != nil {
		return huma.Error500InternalServerError("failed to load public media status")
	}
	for index := range media {
		if err := refreshPublicMediaState(ctx, h.db, h.publicMedia, &media[index]); err != nil {
			return huma.Error500InternalServerError("failed to refresh public media status")
		}
	}
	return nil
}

// validateDynamicPublicationCapabilities asks each network what the account
// allows right now. Network latency dominates, so destinations run together;
// issues keep destination order.
func (h *PublicationHandler) validateDynamicPublicationCapabilities(ctx context.Context, snapshot publicationValidationSnapshot) []capabilities.ValidationIssue {
	found := make([][]capabilities.ValidationIssue, len(snapshot.destinations))
	var group errgroup.Group
	group.SetLimit(accountLookupConcurrency)
	for i := range snapshot.destinations {
		destination := &snapshot.destinations[i]
		if destination.account.ID == "" || (destination.account.PublishingConnectionID != "" && destination.account.Platform != capabilities.ProviderTikTok) {
			continue
		}
		group.Go(func() error {
			found[i] = h.validateDynamicDestination(ctx, destination)
			return nil
		})
	}
	_ = group.Wait()
	return slices.Concat(found...)
}

func (h *PublicationHandler) validateDynamicDestination(ctx context.Context, destination *validationDestination) []capabilities.ValidationIssue {
	var issues []capabilities.ValidationIssue
	result, problem := h.refreshDestinationCapabilities(ctx, destination)
	if problem != nil {
		issues = append(issues, *problem)
	}
	if result != nil {
		for position, segment := range destination.segments {
			issues = append(issues, dynamicSettingIssues(destination.rendition, segment.ID, segment.Settings, *result)...)
			issues = append(issues, validateDynamicConstraints(destination.rendition, segment, position, segment.Settings, result.Constraints)...)
		}
	}
	nameIssueAccount(issues, destination.rendition)
	return issues
}

// nameIssueAccount says whose version has these problems. Two accounts of one
// network can differ, so the network alone does not tell.
func nameIssueAccount(issues []capabilities.ValidationIssue, rendition models.Rendition) {
	for i := range issues {
		issues[i].SocialAccountID = rendition.SocialAccountID
	}
}

func (h *PublicationHandler) refreshDestinationCapabilities(ctx context.Context, destination *validationDestination) (*platform.AccountCapabilityResult, *capabilities.ValidationIssue) {
	account, rendition := destination.account, destination.rendition
	if account.PublishingConnectionID != "" {
		result := h.ConnectionCapabilities.tikTok(ctx, account, renditionCapability(account, rendition).OutputProfile)
		if result.UnavailableReason != "" {
			problem := dynamicPublicationIssue(rendition, "account_capability_refresh_failed", result.UnavailableReason, "privacy_level")
			return nil, &problem
		}
		return &result, nil
	}
	// X can still check a post against its standard limits if a live lookup fails.
	failure := func(code, message, field string) (*platform.AccountCapabilityResult, *capabilities.ValidationIssue) {
		problem := dynamicPublicationIssue(rendition, code, message, field)
		if account.Platform != capabilities.ProviderX {
			return nil, &problem
		}
		problem.Severity = "warning"
		fallback := standardXPublishingCapabilities()
		return &fallback, &problem
	}
	key := platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)
	h.providersMu.RLock()
	provider, ok := h.providers[key].(platform.AccountCapabilityProvider)
	h.providersMu.RUnlock()
	if !ok || h.tokenSource == nil {
		if account.Platform != capabilities.ProviderX {
			return nil, nil
		}
		return failure("account_capability_refresh_failed", "Account limits could not be refreshed; standard X limits were applied.", "capabilities")
	}
	token, err := h.tokenSource.GetValidAccessToken(ctx, account.ID)
	if err != nil {
		return failure("account_capability_authorization_failed", "Could not confirm access to this account. Try again, or reconnect it.", "authorization")
	}
	result, err := provider.ResolveAccountPublishingCapabilities(ctx, token, platform.AccountCapabilityInput{
		Intent:        publishingIntentForProfile(rendition.Profile),
		OutputProfile: rendition.OutputProfile,
		Settings:      destination.settings,
	})
	if err != nil {
		return failure("account_capability_refresh_failed", err.Error(), "capabilities")
	}
	if err := persistAccountCapabilityState(ctx, h.db, account.ID, result); err != nil {
		problem := dynamicPublicationIssue(rendition, "account_capability_cache_failed", "Account limits were verified but could not be cached.", "capabilities")
		problem.Severity = "warning"
		return &result, &problem
	}
	return &result, nil
}

func dynamicSettingIssues(rendition models.Rendition, segmentID string, settings map[string]any, result platform.AccountCapabilityResult) []capabilities.ValidationIssue {
	var issues []capabilities.ValidationIssue
	removed := func(code, key string) {
		message := fmt.Sprintf("“%s” is no longer available for this account. Choose something else in the post's settings.", settingName(rendition.Platform, key))
		issues = append(issues, dynamicSegmentIssue(rendition, segmentID, code, message, key))
	}
	for key, available := range result.AvailableFeatures {
		// Options the account still allows, such as mentioning nobody, are checked below.
		if len(result.SettingOptions[key]) > 0 {
			continue
		}
		if !available && publicationSettingEnabled(settings[key]) {
			removed("account_capability_removed", key)
		}
	}
	for source, options := range result.Options {
		key := dynamicOptionSettingKey(source)
		if key == "" {
			continue
		}
		selected := settingx.String(settings, key)
		if selected != "" && !slices.ContainsFunc(options, func(option platform.DestinationOption) bool { return option.Value == selected }) {
			removed("dynamic_option_removed", key)
		}
	}
	for key, allowed := range result.SettingOptions {
		selected := settingx.String(settings, key)
		if selected == "" || slices.Contains(allowed, selected) {
			continue
		}
		message := result.UnavailableReason
		if message == "" {
			message = unavailableSettingOptionMessage(rendition.Platform, key)
		}
		issue := dynamicSegmentIssue(rendition, segmentID, "setting_option_unavailable", message, key)
		issues = append(issues, issue)
	}
	return issues
}

func dynamicSegmentIssue(rendition models.Rendition, segmentID, code, message, field string) capabilities.ValidationIssue {
	issue := dynamicPublicationIssue(rendition, code, message, field)
	issue.SegmentID, issue.Scope, issue.ScopeID = segmentID, capabilities.SettingScopeSegment, segmentID
	return issue
}

func validateDynamicConstraints(rendition models.Rendition, segment RenditionSegmentResponse, position int, settings map[string]interface{}, constraints map[string]interface{}) []capabilities.ValidationIssue {
	issues := []capabilities.ValidationIssue{}
	appendIssue := func(code, message, field string) {
		issue := dynamicSegmentIssue(rendition, segment.ID, code, message, field)
		issue.Parameters = map[string]any{"segment_position": position}
		issues = append(issues, issue)
	}
	if limit, ok := dynamicInt(constraints["text_limit"]); ok && limit > 0 {
		if label, length := capabilities.PostTextLength(rendition.Platform, segment.Body, settings); length > limit {
			appendIssue("dynamic_text_limit", capabilities.OverTextLimit(label, length, limit), "body")
		}
	}
	outputMedia := deliveredSegmentMedia(segment)
	if limit, ok := dynamicInt(constraints["media_max_count"]); ok && limit > 0 && len(outputMedia) > limit {
		appendIssue("dynamic_media_limit", fmt.Sprintf("This account currently supports at most %d media items.", limit), "media")
	}
	issues = append(issues, validateDynamicVideoConstraints(rendition, segment, position, constraints)...)
	if limit, ok := dynamicInt(constraints["poll_max_options"]); ok && limit > 0 {
		if count := len(strings.Split(strings.TrimSpace(fmt.Sprint(settings["poll_options"])), "\n")); count > limit {
			appendIssue("dynamic_poll_limit", fmt.Sprintf("This account currently supports at most %d poll options.", limit), "poll_options")
		}
	}
	return issues
}

func validateDynamicVideoConstraints(rendition models.Rendition, segment RenditionSegmentResponse, position int, constraints map[string]interface{}) []capabilities.ValidationIssue {
	issues := []capabilities.ValidationIssue{}
	appendIssue := func(code, message string) {
		issue := dynamicSegmentIssue(rendition, segment.ID, code, message, "media")
		issue.Parameters = map[string]any{"segment_position": position}
		issues = append(issues, issue)
	}
	if limit, ok := dynamicInt(constraints["max_video_duration_seconds"]); ok && limit > 0 {
		for _, media := range segment.Media {
			if strings.HasPrefix(strings.ToLower(media.MimeType), "video/") && media.DurationMS > int64(limit)*1000 {
				appendIssue("dynamic_video_duration", fmt.Sprintf("Video must be %d seconds or less for this account.", limit))
				break
			}
		}
	}
	if limit, ok := dynamicInt64(constraints["max_video_size_bytes"]); ok && limit > 0 {
		for _, media := range segment.Media {
			if strings.HasPrefix(strings.ToLower(media.MimeType), "video/") && media.Size > limit {
				appendIssue("dynamic_video_size", "Video file is too large for this account.")
				break
			}
		}
	}
	return issues
}

func dynamicPublicationIssue(rendition models.Rendition, code, message, field string) capabilities.ValidationIssue {
	return capabilities.ValidationIssue{
		Severity:        "error",
		Code:            code,
		Message:         message,
		FallbackMessage: message,
		Provider:        rendition.Platform,
		Profile:         rendition.Profile,
		OutputProfile:   rendition.OutputProfile,
		Scope:           capabilities.SettingScopeDestination,
		ScopeID:         rendition.ID,
		Field:           field,
	}
}

func publicationSettingEnabled(value interface{}) bool {
	switch typed := value.(type) {
	case nil:
		return false
	case bool:
		return typed
	case string:
		return strings.TrimSpace(typed) != "" && !strings.EqualFold(strings.TrimSpace(typed), "false")
	default:
		return true
	}
}

func dynamicOptionSettingKey(source string) string {
	switch source {
	case "tiktok_privacy_levels":
		return "privacy_level"
	case "youtube_categories":
		return "category_id"
	case "youtube_playlists":
		return "playlist_id"
	default:
		return ""
	}
}

type publicationValidationSnapshot struct {
	trackedLinks []publicationtracking.Problem
	destinations []validationDestination
}

type validationDestination struct {
	rendition models.Rendition
	account   models.SocialAccount
	// segments hold what the account will send, with its settings underneath.
	segments []RenditionSegmentResponse
	media    []MediaSummary
	settings map[string]any
	// problems are the parts of a segment that cannot be sent as they are.
	problems []capabilities.ValidationIssue
}

// checkFiles reports files that cannot go out: the media of each post and the
// covers, thumbnails and captions its settings name.
func (destination *validationDestination) checkFiles(chosen map[string]string) {
	for i, segment := range destination.segments {
		report := func(field, message string) {
			issue := dynamicSegmentIssue(destination.rendition, segment.ID, "media_unavailable", message, field)
			setIssueSegmentPosition(&issue, segment.ID, i)
			destination.problems = append(destination.problems, issue)
		}
		media := deliveredSegmentMedia(segment)
		if strings.HasPrefix(segment.ID, "legacy:") {
			media = destination.media
		}
		for _, item := range media {
			if item.Problem != "" {
				report("media", item.Problem)
			}
		}
		files := outgoing.FileIDs(segment.Settings)
		for _, key := range slices.Sorted(maps.Keys(files)) {
			if problem := chosen[files[key]]; problem != "" {
				report(key, problem)
			}
		}
	}
}

// resolveOutgoing replaces stored text and settings with what goes out.
func (destination *validationDestination) resolveOutgoing(source outgoing.Source, postName string, rows []models.RenditionSegment) {
	version := outgoing.Version{
		PostName: postName, Rendition: &destination.rendition, Account: &destination.account,
		Settings: destination.settings, Posts: len(rows),
	}
	for i := range destination.segments {
		segment := &destination.segments[i]
		stored := models.RenditionSegment{Body: segment.Body, Title: segment.Title, Description: segment.Description}
		post := version.Stored(stored, segment.Settings)
		if len(rows) > 0 {
			resolved, err := source.Post(version, rows[i], segment.Settings, len(deliveredSegmentMedia(*segment)))
			if err != nil {
				issue := outgoingIssue(destination.rendition, segment.ID, err)
				setIssueSegmentPosition(&issue, segment.ID, i)
				destination.problems = append(destination.problems, issue)
			} else {
				post = resolved
			}
		}
		delete(post.Settings, posttext.NativeSettingsKey)
		segment.Body, segment.Title, segment.Description, segment.Settings = post.Body, post.Title, post.Description, post.Settings
	}
}

func outgoingIssue(rendition models.Rendition, segmentID string, err error) capabilities.ValidationIssue {
	if errors.Is(err, publicationsource.ErrTrackedLinks) || errors.Is(err, publicationsource.ErrTrackedLinkText) {
		return trackedLinkIssue(rendition, segmentID, err)
	}
	issue := capabilities.ValidationIssue{
		Severity: "error", Code: "mention_choice_invalid", Field: "mentions", Message: err.Error(),
		Provider: rendition.Platform, Scope: capabilities.SettingScopeSegment, ScopeID: segmentID,
	}
	var problem *outgoing.Error
	if !errors.As(err, &problem) {
		return issue
	}
	issue.Message = problem.Err.Error()
	switch problem.Part {
	case outgoing.PartPoll:
		issue.Code, issue.Field = "poll_resolution_required", "poll"
	case outgoing.PartJoinedPoll:
		issue.Code, issue.Field = "poll_join_conflict", "poll"
	case outgoing.PartLink:
		issue.Code, issue.Field = "link_choice_invalid", "url"
	case outgoing.PartText, outgoing.PartMentions, outgoing.PartCaption:
	}
	return issue
}

func (h *PublicationHandler) loadPublicationValidationSnapshotWithDB(ctx context.Context, db bun.IDB, publicationID string) (publicationValidationSnapshot, error) {
	publicationIDs := []string{publicationID}
	renditionsByPublication, mediaByRendition, _, err := h.loadPublicationListRenditions(ctx, db, publicationIDs)
	if err != nil {
		return publicationValidationSnapshot{}, err
	}
	renditionSegments, mediaBySegment, err := h.loadPublicationListRenditionSegments(ctx, db, publicationIDs)
	if err != nil {
		return publicationValidationSnapshot{}, err
	}
	renditions := renditionsByPublication[publicationID]
	accounts, err := h.loadValidationAccountsWithDB(ctx, db, renditionAccountIDsFromModels(renditions))
	if err != nil {
		return publicationValidationSnapshot{}, err
	}
	canonicalSegments, err := loadCanonicalSegmentsWithDB(ctx, db, publicationID)
	if err != nil {
		return publicationValidationSnapshot{}, err
	}
	source, err := outgoing.NewSource(canonicalSegments)
	if err != nil {
		return publicationValidationSnapshot{}, err
	}
	var post models.Publication
	if err := db.NewSelect().Model(&post).Column("title", "workspace_id").Where("id = ?", publicationID).Scan(ctx); err != nil {
		return publicationValidationSnapshot{}, err
	}
	destinations := make([]validationDestination, len(renditions))
	for i, rendition := range renditions {
		settings, err := settingx.DecodePersisted[any](rendition.SettingsJSON, "rendition settings")
		if err != nil {
			return publicationValidationSnapshot{}, err
		}
		destinations[i] = validationDestination{
			rendition: rendition, account: accounts[rendition.SocialAccountID], settings: settings,
			media:    mediaByRendition[rendition.ID],
			segments: renditionSegmentResponses(rendition, renditionSegments[rendition.ID], mediaBySegment),
		}
		destinations[i].resolveOutgoing(source, post.Title, renditionSegments[rendition.ID])
	}
	if err := checkDestinationFiles(ctx, db, post.WorkspaceID, destinations); err != nil {
		return publicationValidationSnapshot{}, err
	}
	trackedLinks, err := publicationtracking.Check(ctx, db, publicationID, nil)
	if err != nil && !errors.Is(err, publicationtracking.ErrUnavailable) {
		// Undecodable choices are reported on each output below.
		return publicationValidationSnapshot{}, err
	}
	return publicationValidationSnapshot{destinations: destinations, trackedLinks: trackedLinks}, nil
}

func checkDestinationFiles(ctx context.Context, db bun.IDB, workspaceID string, destinations []validationDestination) error {
	var ids []string
	for _, destination := range destinations {
		for _, segment := range destination.segments {
			ids = slices.AppendSeq(ids, maps.Values(outgoing.FileIDs(segment.Settings)))
		}
	}
	chosen, err := outgoing.FileProblems(ctx, db, workspaceID, ids)
	if err != nil {
		return err
	}
	for i := range destinations {
		destinations[i].checkFiles(chosen)
	}
	return nil
}

func (h *PublicationHandler) validatePublicationByIDWithDB(ctx context.Context, db bun.IDB, publicationID string) ([]capabilities.ValidationIssue, error) {
	snapshot, err := h.loadPublicationValidationSnapshotWithDB(ctx, db, publicationID)
	if err != nil {
		return nil, err
	}
	return validatePublicationSnapshot(snapshot), nil
}

func validatePublicationSnapshot(snapshot publicationValidationSnapshot) []capabilities.ValidationIssue {
	issues := []capabilities.ValidationIssue{}
	for i := range snapshot.destinations {
		destination, start := &snapshot.destinations[i], len(issues)
		rendition, account, segments := destination.rendition, destination.account, destination.segments
		segmentMedia, destinationMedia := renditionSegmentMedia(segments, destination.media)
		if len(destinationMedia) == 0 && !slices.ContainsFunc(segments, segmentSaysSomething) {
			issues = append(issues, dynamicPublicationIssue(rendition, "content_required", "Add text or media", "body"))
		}
		if len(segments) > 1 && capabilities.TakesOnePost(rendition.Platform) {
			issues = append(issues, dynamicPublicationIssue(rendition, "thread_unsupported", "This network takes one post at a time. Join the thread into one post or remove the others.", "segments"))
		}
		issues = append(issues, destination.problems...)
		for segmentIndex, segment := range segments {
			issues = append(issues, validateTextCardOutput(rendition, segment)...)
			segmentIssues := validateRenditionOutput(account, rendition, segment, len(segments), capabilityMediaFromSummaries(segmentMedia[segmentIndex]), destinationMedia)
			for index := range segmentIssues {
				setIssueSegmentPosition(&segmentIssues[index], segment.ID, segmentIndex)
				segmentIssues[index].Scope = capabilities.SettingScopeSegment
				segmentIssues[index].ScopeID = segment.ID
				if segmentIssues[index].OutputProfile == "" {
					segmentIssues[index].OutputProfile = rendition.OutputProfile
				}
			}
			issues = append(issues, segmentIssues...)
			for _, media := range segment.Media {
				mediaIssues := capabilities.ValidateMediaSettings(
					rendition.Platform,
					rendition.OutputProfile,
					rendition.Profile,
					capabilityMediaFromSummary(media),
					media.Settings,
				)
				mediaIssues = append(mediaIssues, accountMediaSettingsIssues(account, rendition, media)...)
				for index := range mediaIssues {
					setIssueSegmentPosition(&mediaIssues[index], segment.ID, segmentIndex)
				}
				issues = append(issues, mediaIssues...)
			}
		}
		if account.ID != "" {
			if issue := discordChannelIssue(account, rendition.Profile, rendition.OutputProfile, destination.settings); issue != nil {
				issue.ScopeID = rendition.ID
				issues = append(issues, *issue)
			}
			issues = append(issues, renditionScopeIssues(rendition, account)...)
		}
		issues = append(issues, renditionProcessingIssues(rendition)...)
		for _, problem := range snapshot.trackedLinks {
			if problem.RenditionID == rendition.ID {
				issues = append(issues, trackedLinkIssue(rendition, "", problem.Err))
			}
		}
		nameIssueAccount(issues[start:], rendition)
	}
	return issues
}

func instagramLoginSettingsIssues(account models.SocialAccount, rendition models.Rendition, settings map[string]any) []capabilities.ValidationIssue {
	if !isInstagramLoginAccount(account) {
		return nil
	}
	return capabilities.InstagramLoginSettingsIssues(capabilities.Capability{
		Provider: rendition.Platform, Profile: rendition.Profile, OutputProfile: rendition.OutputProfile,
	}, settings)
}

func accountMediaSettingsIssues(account models.SocialAccount, rendition models.Rendition, media MediaSummary) []capabilities.ValidationIssue {
	issues := instagramLoginSettingsIssues(account, rendition, media.Settings)
	if account.PublishingConnectionID != "" {
		issues = capabilities.ZernioSettingsIssues(capabilities.Capability{Provider: account.Platform, Profile: rendition.Profile}, media.Settings)
	}
	for index := range issues {
		issues[index].MediaID = media.ID
		issues[index].ScopeID = media.ID
	}
	return issues
}

func capabilityMediaFromSummary(item MediaSummary) capabilities.MediaItem {
	return capabilities.MediaItem{
		ID:              item.ID,
		MimeType:        item.MimeType,
		Size:            item.Size,
		Width:           item.Width,
		Height:          item.Height,
		DurationMS:      item.DurationMS,
		AnalysisStatus:  item.AnalysisStatus,
		AnalysisError:   item.AnalysisError,
		PublicURLReady:  item.PublicURLReady,
		PublicURLStatus: item.PublicURLStatus,
		PublicURLError:  item.PublicURLError,
		URL:             item.URL,
		AltText:         item.AltText,
	}
}

func capabilityMediaFromSummaries(items []MediaSummary) []capabilities.MediaItem {
	out := make([]capabilities.MediaItem, 0, len(items))
	for _, item := range items {
		out = append(out, capabilityMediaFromSummary(item))
	}
	return out
}

func mergePublicationSettings(base, overrides map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(overrides))
	maps.Copy(out, base)
	maps.Copy(out, overrides)
	return out
}

func setIssueSegmentPosition(issue *capabilities.ValidationIssue, segmentID string, position int) {
	issue.SegmentID = segmentID
	parameters := make(map[string]any, len(issue.Parameters)+1)
	maps.Copy(parameters, issue.Parameters)
	parameters["segment_position"] = position
	issue.Parameters = parameters
}

func (h *PublicationHandler) loadValidationAccountsWithDB(ctx context.Context, db bun.IDB, accountIDs []string) (map[string]models.SocialAccount, error) {
	uniqueIDs := uniqueNonEmpty(accountIDs)
	if len(uniqueIDs) == 0 {
		return map[string]models.SocialAccount{}, nil
	}
	var accounts []models.SocialAccount
	if err := db.NewSelect().
		Model(&accounts).
		Where("id IN (?)", bun.List(uniqueIDs)).
		Where("is_active = ?", true).
		Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to load social account scopes")
	}
	out := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		out[account.ID] = account
	}
	return out, nil
}

func renditionScopeIssues(rendition models.Rendition, account models.SocialAccount) []capabilities.ValidationIssue {
	if account.PublishingConnectionID != "" {
		return nil
	}
	granted := splitScopes(account.GrantedScopes)
	capability, found := capabilities.FindOutput(account.Platform, rendition.OutputProfile)
	if !found {
		capability, found = capabilities.Find(account.Platform, rendition.Profile)
	}
	if !found {
		return nil
	}
	settings := map[string]any{}
	if err := json.Unmarshal([]byte(rendition.SettingsJSON), &settings); err != nil {
		return []capabilities.ValidationIssue{{
			Severity: "error", Code: "provider_policy_invalid",
			Message:  "Destination provider policy settings are invalid.",
			Provider: rendition.Platform, Profile: rendition.Profile, Field: "settings",
		}}
	}
	policyMode := providerreadiness.PublicationPolicyMode(account, capability, settings)
	missing := missingScopes(providerreadiness.RequiredScopesForSubject(providerreadiness.Subject{
		Provider: account.Platform, AccountKind: providerreadiness.AccountKind(account),
		OutputProfile: capability.OutputProfile, Operation: providerreadiness.OperationPublishImmediate,
		PolicyMode: policyMode,
	}), granted)
	if len(missing) == 0 {
		return nil
	}
	return []capabilities.ValidationIssue{{
		Severity: "error",
		Code:     "missing_scope",
		Message:  "This account needs more access to publish. Reconnect it and allow: " + strings.Join(missing, ", "),
		Provider: rendition.Platform,
		Profile:  rendition.Profile,
		Field:    "granted_scopes",
	}}
}

func renditionProcessingIssues(rendition models.Rendition) []capabilities.ValidationIssue {
	if rendition.Status != models.RenditionStatusFailed || strings.TrimSpace(rendition.ErrorMessage) == "" {
		return nil
	}
	return []capabilities.ValidationIssue{{
		Severity: "error",
		Code:     "native_processing_failed",
		Message:  rendition.ErrorMessage,
		Provider: rendition.Platform,
		Profile:  rendition.Profile,
		Field:    "status",
	}}
}

func (h *PublicationHandler) requirePublicationReadinessWithDB(
	ctx context.Context,
	db bun.IDB,
	publication *models.Publication,
	operation providerreadiness.Operation,
	intent providerreadiness.ExecutionIntent,
	lock bool,
) error {
	if h == nil || db == nil || publication == nil {
		return &providerreadiness.NotReadyError{Decision: providerreadiness.UnavailableDecision(operation)}
	}
	var renditions []models.Rendition
	renditionsQuery := db.NewSelect().Model(&renditions).
		Where("publication_id = ?", publication.ID).
		OrderExpr("id ASC")
	if lock {
		renditionsQuery = renditionsQuery.For("NO KEY UPDATE")
	}
	if err := renditionsQuery.Scan(ctx); err != nil {
		return err
	}
	accountIDs := make([]string, 0, len(renditions))
	for _, rendition := range renditions {
		accountIDs = append(accountIDs, rendition.SocialAccountID)
	}
	accounts, err := loadReadinessAccountsWithDB(ctx, db, publication.WorkspaceID, accountIDs, lock)
	if err != nil {
		return err
	}
	for _, rendition := range renditions {
		if err := h.requireRenditionReadinessWithDB(ctx, db, accounts[rendition.SocialAccountID], rendition, operation, intent); err != nil {
			return err
		}
	}
	return nil
}

func (h *PublicationHandler) requireRenditionReadinessWithDB(
	ctx context.Context,
	db bun.IDB,
	account models.SocialAccount,
	rendition models.Rendition,
	operation providerreadiness.Operation,
	intent providerreadiness.ExecutionIntent,
) error {
	if account.PublishingConnectionID != "" {
		_, supported := capabilities.ZernioCapability(account.Platform, rendition.Profile, rendition.OutputProfile)
		if rendition.Platform != account.Platform || !supported {
			return fmt.Errorf("publishing connection does not support this output")
		}
	}
	connectorCapabilities, connectorBacked, err := h.connectorCapabilitiesWithDB(ctx, db, account)
	if err != nil {
		return err
	}
	if connectorBacked {
		if !supportsRendition(connectorCapabilities, rendition) {
			return fmt.Errorf("connector does not support output profile %q", rendition.OutputProfile)
		}
		return nil
	}
	if h.readiness == nil {
		return &providerreadiness.NotReadyError{Decision: providerreadiness.UnavailableDecision(operation)}
	}
	capability := renditionCapability(account, rendition)
	settings := map[string]any{}
	if err := json.Unmarshal([]byte(rendition.SettingsJSON), &settings); err != nil {
		return fmt.Errorf("decode rendition provider policy settings: %w", err)
	}
	readiness := h.readiness.WithLedger(providerreadiness.NewRepository(db))
	decision := readiness.DecideAccountPublication(
		ctx,
		account,
		capability,
		operation,
		intent,
		providerreadiness.PublicationPolicyMode(account, capability, settings),
	)
	if !decision.Publishable {
		return &providerreadiness.NotReadyError{Decision: decision}
	}
	return nil
}

func supportsRendition(catalog []capabilities.Capability, rendition models.Rendition) bool {
	for _, capability := range catalog {
		if capability.OutputProfile == rendition.OutputProfile ||
			(rendition.OutputProfile == "" && capability.Profile == rendition.Profile) {
			return true
		}
	}
	return false
}

func renditionCapability(account models.SocialAccount, rendition models.Rendition) capabilities.Capability {
	if account.PublishingConnectionID != "" {
		capability, _ := capabilities.ZernioCapability(account.Platform, rendition.Profile, rendition.OutputProfile)
		return capability
	}
	if capability, found := capabilities.FindOutput(account.Platform, rendition.OutputProfile); found {
		return capability
	}
	if capability, found := capabilities.Find(account.Platform, rendition.Profile); found {
		return capability
	}
	return capabilities.Capability{
		Provider: account.Platform, Profile: rendition.Profile, OutputProfile: rendition.OutputProfile,
	}
}

func loadReadinessAccountsWithDB(
	ctx context.Context,
	db bun.IDB,
	workspaceID string,
	accountIDs []string,
	lock bool,
) (map[string]models.SocialAccount, error) {
	uniqueIDs := uniqueNonEmpty(accountIDs)
	if len(uniqueIDs) == 0 {
		return map[string]models.SocialAccount{}, nil
	}
	var accounts []models.SocialAccount
	query := db.NewSelect().Model(&accounts).
		Where("workspace_id = ?", workspaceID).
		Where("is_active = ?", true).
		Where("id IN (?)", bun.List(uniqueIDs)).
		Order("id ASC")
	if lock {
		query = query.For("NO KEY UPDATE")
	}
	if err := query.Scan(ctx); err != nil {
		return nil, huma.Error500InternalServerError("failed to validate social accounts")
	}
	if len(accounts) != len(uniqueIDs) {
		return nil, huma.Error400BadRequest("One of these accounts is disconnected or belongs to another workspace. Reconnect it or remove it from the post.")
	}
	result := make(map[string]models.SocialAccount, len(accounts))
	for _, account := range accounts {
		result[account.ID] = account
	}
	return result, nil
}

func (h *PublicationHandler) validateRepostOverride(ctx context.Context, workspaceID, userID string, input repostservice.Override) (repostservice.Override, error) {
	if h.reposts == nil {
		return repostservice.NormalizeOverride(input)
	}
	return h.reposts.ValidateOverride(ctx, workspaceID, userID, repostRequestCredential(ctx), input)
}

// All enqueue callers retain the same actionable validation details, including
// workers that cannot make a separate interactive validation request.
func publicationValidationError(issues []capabilities.ValidationIssue) error {
	var messages []string
	networks := map[string][]string{}
	for _, issue := range issues {
		if issue.Severity != "error" {
			continue
		}
		message := issue.FallbackMessage
		if message == "" {
			message = issue.Message
		}
		if !slices.Contains(messages, message) {
			messages = append(messages, message)
		}
		if network := capabilities.ProviderDisplayName(issue.Provider); network != "" && !slices.Contains(networks[message], network) {
			networks[message] = append(networks[message], network)
		}
	}
	if len(messages) == 0 {
		return nil
	}
	for index, message := range messages {
		if named := networks[message]; len(named) > 0 {
			messages[index] = strings.Join(named, ", ") + ": " + message
		}
		// A reason on its own reads as a label; several read as sentences.
		if len(messages) > 1 && !strings.HasSuffix(messages[index], ".") {
			messages[index] += "."
		}
	}
	return &publicationBlockedError{message: strings.Join(messages, " "), issues: issues}
}

// publicationBlockedError says what stops a post. It
// matches errPublicationValidationBlocked, which only says that something does.
type publicationBlockedError struct {
	message string
	issues  []capabilities.ValidationIssue
}

func (e *publicationBlockedError) Error() string { return e.message }

func (e *publicationBlockedError) Is(target error) bool {
	return target == errPublicationValidationBlocked
}

// segmentSaysSomething ignores the title: the composer names every wordless
// draft, so a title alone is not a post.
func segmentSaysSomething(segment RenditionSegmentResponse) bool {
	if strings.TrimSpace(segment.Body+segment.URL+segment.Description) != "" {
		return true
	}
	return strings.TrimSpace(settingx.String(segment.Settings, "poll_options")) != "" || segment.Settings["poll"] != nil
}

func hasBlockingIssues(issues []capabilities.ValidationIssue) bool {
	for _, issue := range issues {
		if issue.Severity == "error" {
			return true
		}
	}
	return false
}

func validateRenditionOutput(account models.SocialAccount, rendition models.Rendition, segment RenditionSegmentResponse, count int, media, destinationMedia []capabilities.MediaItem) []capabilities.ValidationIssue {
	if account.PublishingConnectionID != "" {
		return capabilities.ValidateZernioSegment(rendition, count, segment.Body, segment.Title, segment.Description, media, segment.Settings)
	}
	issues := capabilities.ValidateSegmentOutput(rendition.Platform, rendition.OutputProfile, rendition.Profile, segment.Body, segment.Title, segment.Description, media, destinationMedia, segment.Settings)
	return append(issues, instagramLoginSettingsIssues(account, rendition, segment.Settings)...)
}

// renditionSegmentMedia returns each segment's delivered media and the media of
// the whole rendition, which destination-scoped settings are validated against.
func renditionSegmentMedia(segments []RenditionSegmentResponse, renditionMedia []MediaSummary) ([][]MediaSummary, []capabilities.MediaItem) {
	segmentMedia := make([][]MediaSummary, len(segments))
	destinationMedia := make([]capabilities.MediaItem, 0, len(segments))
	for index, segment := range segments {
		segmentMedia[index] = deliveredSegmentMedia(segment)
		if strings.HasPrefix(segment.ID, "legacy:") {
			segmentMedia[index] = renditionMedia
		}
		destinationMedia = append(destinationMedia, capabilityMediaFromSummaries(segmentMedia[index])...)
	}
	return segmentMedia, destinationMedia
}

func unavailableSettingOptionMessage(provider, key string) string {
	if provider == capabilities.ProviderTikTok && key == "privacy_level" {
		return platform.TikTokAudienceUnavailable.Error()
	}
	if provider == capabilities.ProviderDiscord && key == "mention_policy" {
		return "That Discord mention setting is not allowed by the bot's permissions in this channel."
	}
	return fmt.Sprintf("“%s” is not available for this account.", settingName(provider, key))
}

// settingName is what the post's settings call a setting, never its stored key.
func settingName(provider, key string) string {
	for _, capability := range capabilities.All() {
		if capability.Provider != provider {
			continue
		}
		for _, setting := range capability.Settings {
			if setting.Key == key && strings.TrimSpace(setting.Label) != "" {
				return setting.Label
			}
		}
	}
	return strings.ReplaceAll(key, "_", " ")
}
