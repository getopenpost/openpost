package publisher

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/connectors"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationpoll"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/settingx"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

// deliveryTarget is one destination's resolved account, provider, credential
// and readiness evidence. Publishes and replies share it.
type deliveryTarget struct {
	publication   *models.Publication
	rendition     *models.Rendition
	authorization *models.PublicationAuthorization
	account       *models.SocialAccount
	provider      platform.Publisher
	providerKey   string
	// refreshable is false for connector-backed and instance-credential
	// providers, which do not use the account's OAuth token.
	refreshable  bool
	token        string
	readiness    *writeReadiness
	baseSettings map[string]any
}

func (t *deliveryTarget) writeScope(subject, operation string) providerWriteScope {
	scope := providerWriteScope{deliveryTarget: t, subject: subject, operation: operation}
	if t.authorization != nil {
		scope.operationID = strings.Join([]string{"authorization", t.authorization.ID, subject, operation}, ":")
	}
	return scope
}

// deliveryPlan is a rendition whose every unpublished output has passed all
// local and provider-side validation. Execution starts only from a complete
// plan, so a thread never stops half-published on a predictable failure.
type deliveryPlan struct {
	*deliveryTarget
	segments []preparedSegment
	// destinationMedia is every attachment of the rendition, including those
	// of segments already published, so a retried thread keeps the shape its
	// settings were validated against.
	destinationMedia []capabilities.MediaItem
	// legacy marks a rendition without normalized segments. It is delivered as
	// one synthetic segment whose provider-write subject is the rendition ID.
	legacy bool
}

// preparedSegment is one output's final delivery input. Each segment owns its
// body, description and settings; no segment's resolution leaks into another.
type preparedSegment struct {
	id            string
	row           *models.RenditionSegment
	body          string
	title         string
	description   string
	settings      map[string]any
	media         []models.MediaAttachment
	cover         *models.MediaAttachment
	altTexts      []string
	mediaSettings []map[string]any
	// externalID is the post's own identity, known once it is published.
	externalID   string
	firstComment string
}

func (p *preparedSegment) published() bool {
	return p.row != nil && p.row.Status == models.RenditionStatusPublished
}

// connectorTarget is a connector-backed account's publisher and the
// capability its installation declares for the rendition output.
type connectorTarget struct {
	publisher      platform.Publisher
	installationID string
	capability     capabilities.Capability
}

func (s *Service) connectorForAccount(ctx context.Context, account *models.SocialAccount, outputProfile, profile string) (*connectorTarget, error) {
	if account.PublishingConnectionID != "" || s.connectorStore == nil || s.connectorRegistry == nil {
		return nil, nil
	}
	binding, err := s.connectorStore.BindingForAccount(ctx, account.WorkspaceID, account.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	client, entry, err := s.connectorRegistry.ClientForWorkspace(binding.InstallationID, account.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if binding.CapabilityRevision != entry.Manifest.CapabilityRevision {
		return nil, fmt.Errorf("connector capabilities changed; reconnect account before publishing")
	}
	for _, capability := range entry.Capabilities() {
		if (outputProfile != "" && capability.OutputProfile == outputProfile) ||
			(outputProfile == "" && capability.Profile == profile) {
			return &connectorTarget{
				publisher:      connectors.NewPublisher(client, binding.ConnectionRef, binding.CapabilityRevision),
				installationID: binding.InstallationID,
				capability:     capability,
			}, nil
		}
	}
	return nil, fmt.Errorf("connector installation %q does not support output profile %q", binding.InstallationID, outputProfile)
}

func (s *Service) nativeProvider(account *models.SocialAccount) (platform.Publisher, string, error) {
	providerKey := platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState)
	s.providerMu.RLock()
	provider, ok := s.providers[providerKey]
	s.providerMu.RUnlock()
	if !ok {
		return nil, providerKey, fmt.Errorf("unsupported platform: %s (instance: %s)", account.Platform, account.InstanceURL)
	}
	return provider, providerKey, nil
}

func publisherRenditionCapability(account *models.SocialAccount, rendition *models.Rendition) capabilities.Capability {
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

// prepareReadiness derives the policy from the same settings the plan
// will use for delivery, before removing any authorship-only fields.
func (s *Service) prepareReadiness(ctx context.Context, target *deliveryTarget, intent providerreadiness.ExecutionIntent, connector *connectorTarget) error {
	account, rendition, authorization := target.account, target.rendition, target.authorization
	readiness := writeReadiness{
		connectorBacked: connector != nil,
		capability:      publisherRenditionCapability(account, rendition),
		operation:       providerreadiness.OperationPublishImmediate,
		intent:          intent,
	}
	settingsKind := "provider policy"
	if connector != nil {
		readiness.capability = connector.capability
		settingsKind = "connector"
	} else if s.readiness == nil {
		return &providerreadiness.NotReadyError{
			Decision: providerreadiness.UnavailableDecision(providerreadiness.OperationPublishImmediate),
		}
	}
	if authorization != nil && authorization.PolicyMode == publicationauth.PolicyScheduled {
		readiness.operation = providerreadiness.OperationPublishScheduled
	}
	settings, err := settingx.DecodePersisted[any](rendition.SettingsJSON, settingsKind+" rendition settings")
	if err != nil {
		return err
	}
	readiness.policyMode = providerreadiness.PublicationPolicyMode(*account, readiness.capability, settings)
	if authorization != nil && authorization.ProviderPolicyMode != readiness.policyMode {
		return fmt.Errorf("publication authorization validation failed: provider policy mode changed")
	}
	if err := s.decideWriteReadiness(ctx, *account, readiness); err != nil {
		return err
	}
	target.readiness = &readiness
	target.baseSettings = settings
	return nil
}

// resolveDeliveryTarget loads the destination account once and resolves its
// provider, readiness and credential before any provider call.
func (s *Service) resolveDeliveryTarget(
	ctx context.Context,
	publication *models.Publication,
	rendition *models.Rendition,
	authorization *models.PublicationAuthorization,
	intent providerreadiness.ExecutionIntent,
) (*deliveryTarget, error) {
	account := new(models.SocialAccount)
	if err := s.db.NewSelect().Model(account).Where("id = ? AND workspace_id = ?", rendition.SocialAccountID, publication.WorkspaceID).Scan(ctx); err != nil {
		return nil, fmt.Errorf("account not found: %w", err)
	}
	connector, err := s.connectorForAccount(ctx, account, rendition.OutputProfile, rendition.Profile)
	if err != nil {
		return nil, err
	}
	target := &deliveryTarget{publication: publication, rendition: rendition, authorization: authorization, account: account}
	if err := s.prepareReadiness(ctx, target, intent, connector); err != nil {
		return nil, err
	}
	switch {
	case account.PublishingConnectionID != "":
		if s.connectionPublisher == nil || rendition.Platform != account.Platform {
			return nil, fmt.Errorf("publishing connection is unavailable")
		}
		target.providerKey = account.PublishingBackend
		target.provider, err = s.connectionPublisher(ctx, *account)
		if err != nil {
			return nil, &credentialError{operation: "publishing connection", cause: err}
		}
	case connector != nil:
		target.provider, target.providerKey = connector.publisher, connector.installationID
	default:
		if target.provider, target.providerKey, err = s.nativeProvider(account); err != nil {
			return nil, err
		}
		_, usesInstanceCredential := target.provider.(platform.InstanceCredentialPublisher)
		target.refreshable = !usesInstanceCredential
	}
	if target.refreshable {
		if target.token, err = s.tm.GetValidAccessToken(ctx, account.ID); err != nil {
			return nil, &credentialError{operation: "auth error", cause: err}
		}
	}
	return target, nil
}

// buildDeliveryPlan resolves and validates every unpublished output of a
// rendition. Failures that belong to one segment are recorded on it.
func (s *Service) buildDeliveryPlan(
	ctx context.Context,
	publication *models.Publication,
	rendition *models.Rendition,
	authorization *models.PublicationAuthorization,
	intent providerreadiness.ExecutionIntent,
) (*deliveryPlan, error) {
	var rows []models.RenditionSegment
	if err := s.db.NewSelect().Model(&rows).Where("rendition_id = ?", rendition.ID).Order("position ASC").Scan(ctx); err != nil {
		return nil, fmt.Errorf("loading rendition segments: %w", err)
	}
	target, err := s.resolveDeliveryTarget(ctx, publication, rendition, authorization, intent)
	if err != nil {
		return nil, err
	}
	plan := &deliveryPlan{deliveryTarget: target, legacy: len(rows) == 0}
	if plan.baseSettings == nil {
		plan.baseSettings = map[string]any{}
	}
	delete(plan.baseSettings, posttext.NativeSettingsKey)
	if err := s.withFreshToken(ctx, target, func(token string, _ bool) error {
		return validatePublishingTarget(ctx, target.provider, token, target.account.AccountID, plan.baseSettings)
	}); err != nil {
		return nil, err
	}
	if err := s.prepareSegments(ctx, plan, rows); err != nil {
		return nil, err
	}
	if plan.account.PublishingConnectionID != "" && len(plan.segments) != 1 {
		// Zernio sends a thread as one request, never as a reply chain.
		_, threads := plan.provider.(platform.ThreadPublisher)
		if len(plan.segments) == 0 || plan.readiness.capability.Profile != models.ContentProfileThread || !threads {
			return nil, fmt.Errorf("expected one post segment for this Zernio format")
		}
	}
	for i := range plan.segments {
		segment := &plan.segments[i]
		if segment.published() {
			continue
		}
		if err := s.validatePreparedSegment(ctx, plan, segment); err != nil {
			return nil, s.persistRenditionSegmentOutcome(ctx, segment.row, err)
		}
	}
	return plan, nil
}

// canonicalSource is a publication segment with its decoded settings.
type canonicalSource struct {
	models.PublicationSegment
	settings map[string]any
}

func (s *Service) prepareSegments(ctx context.Context, plan *deliveryPlan, rows []models.RenditionSegment) error {
	if plan.legacy {
		comment := plan.takeFirstComment(0, nil)
		plan.segments = []preparedSegment{{
			firstComment:  comment,
			id:            plan.rendition.ID,
			body:          plan.rendition.Body,
			title:         capabilities.DestinationTitle(plan.rendition.Platform, plan.publication.Title, plan.rendition.Title),
			description:   plan.rendition.Description,
			settings:      maps.Clone(plan.baseSettings),
			media:         []models.MediaAttachment{},
			altTexts:      []string{},
			mediaSettings: []map[string]any{},
		}}
		return s.loadPlanMedia(ctx, plan)
	}
	var canonical []models.PublicationSegment
	if err := s.db.NewSelect().Model(&canonical).Where("publication_id = ?", plan.publication.ID).Order("position ASC").Scan(ctx); err != nil {
		return err
	}
	sources := make(map[string]canonicalSource, len(canonical))
	sourceSettings := make([]map[string]any, 0, len(canonical))
	hasPoll := false
	for _, source := range canonical {
		settings, err := settingx.DecodePersisted[any](source.SettingsJSON, "publication segment settings")
		if err != nil {
			return err
		}
		hasPoll = hasPoll || settings[publicationpoll.SettingsKey] != nil
		sources[source.ID] = canonicalSource{PublicationSegment: source, settings: settings}
		sourceSettings = append(sourceSettings, settings)
	}
	// A single output that carries several sources joins them into one post.
	joinedSingle := len(rows) == 1 && len(canonical) > 1
	plan.segments = make([]preparedSegment, len(rows))
	for i := range rows {
		plan.segments[i] = preparedSegment{id: rows[i].ID, row: &rows[i], externalID: rows[i].ExternalID}
	}
	if err := s.loadPlanMedia(ctx, plan); err != nil {
		return err
	}
	for i := range plan.segments {
		segment := &plan.segments[i]
		settings, err := settingx.DecodePersisted[any](segment.row.SettingsJSON, "rendition segment settings")
		if err != nil {
			return s.persistRenditionSegmentOutcome(ctx, segment.row, err)
		}
		segment.firstComment = plan.takeFirstComment(i, settings)
		if segment.published() {
			if segment.row.ExternalID == "" {
				return fmt.Errorf("published rendition segment %s is missing its external id", segment.id)
			}
			continue
		}
		if err := s.resolveSegmentText(plan, segment, settings, canonical, sources, sourceSettings, hasPoll, joinedSingle); err != nil {
			return s.persistRenditionSegmentOutcome(ctx, segment.row, err)
		}
	}
	return nil
}

// takeFirstComment removes the comment from what is sent with the post. A
// provider that cannot add one keeps the setting, so its checks refuse it
// instead of leaving the comment out without a word.
func (plan *deliveryPlan) takeFirstComment(position int, output map[string]any) string {
	if _, ok := plan.provider.(platform.FirstCommentPoster); !ok {
		return ""
	}
	comment := platform.FirstComment(plan.rendition.Platform, position, plan.baseSettings, output)
	delete(output, platform.FirstCommentSettingKey)
	delete(plan.baseSettings, platform.FirstCommentSettingKey)
	return comment
}

// resolveSegmentText resolves a segment's poll, link, mention and caption
// projections into its own delivery fields.
func (s *Service) resolveSegmentText(
	plan *deliveryPlan,
	segment *preparedSegment,
	settings map[string]any,
	canonical []models.PublicationSegment,
	sources map[string]canonicalSource,
	sourceSettings []map[string]any,
	hasPoll, joinedSingle bool,
) error {
	row, account, rendition := segment.row, plan.account, plan.rendition
	source, hasSource := sources[row.PublicationSegmentID]
	body, settings, err := resolveSegmentPoll(plan, row, canonical, source, hasSource, sourceSettings, hasPoll && joinedSingle, settings)
	if err != nil {
		return err
	}
	settings, err = resolveSegmentLink(plan, segment, canonical, source, settings, joinedSingle)
	if err != nil {
		return err
	}
	delivered, projection, err := publicationsource.DeliveryText(canonical, row.PublicationSegmentID, row.SourceOverridesJSON, row.BodyOverride, settings, joinedSingle, body, rendition.Platform, account.InstanceURL, account.ID)
	if err != nil {
		return fmt.Errorf("mention validation: %w", err)
	}
	// Descriptions mirroring the body follow its projection. The destination
	// settings are copied so one segment's caption never reaches another.
	destination := maps.Clone(plan.baseSettings)
	segmentDescription := posttext.ProjectEquivalentText(row.Description, body, delivered)
	renditionDescription := posttext.ProjectEquivalentText(rendition.Description, body, delivered)
	projectDescriptionSettings(body, delivered, settings, destination)
	field, caption, err := publicationsource.DeliveryCaption(settings, rendition.Platform, account.InstanceURL)
	if err != nil {
		return fmt.Errorf("caption mention validation: %w", err)
	}
	if field != "" {
		segmentDescription, renditionDescription = caption, caption
		settings[field], destination[field] = caption, caption
	}
	delete(settings, posttext.NativeSettingsKey)
	if projection != nil && (account.PublishingConnectionID == "" || len(projection.Spans) > 0) {
		settings[posttext.NativeSettingsKey] = projection
	}
	merged, err := normalizedSettings(mergePublisherSettings(destination, settings))
	if err != nil {
		return err
	}
	segment.body = delivered
	segment.title = capabilities.DestinationTitle(rendition.Platform, plan.publication.Title, row.Title, rendition.Title)
	segment.description = textutil.FirstNonEmptyRaw(segmentDescription, renditionDescription)
	segment.settings = merged
	return nil
}

// resolveSegmentLink keeps automatic cards in sync with outgoing URLs.
// Resolve inheritance from authored text, never from a generated poll block.
func resolveSegmentLink(plan *deliveryPlan, segment *preparedSegment, canonical []models.PublicationSegment, source canonicalSource, settings map[string]any, joinedSingle bool) (map[string]any, error) {
	if source.settings[publicationlink.SettingsKey] != nil {
		row := segment.row
		var authored string
		var err error
		if publicationsource.HasTrackedLinks(canonical) {
			authored, _, err = publicationsource.ResolveOutgoing(canonical, row.PublicationSegmentID, row.SourceOverridesJSON, row.BodyOverride, settings, joinedSingle, plan.account.ID)
			if err != nil {
				return nil, fmt.Errorf("text validation: %w", err)
			}
		} else {
			authored = publicationsource.AuthoredBody(source.PublicationSegment, canonical, row.SourceOverridesJSON, row.BodyOverride, joinedSingle)
		}
		settings, err = publicationlink.ResolveEffective(source.settings, plan.account.ID, plan.rendition.Platform, authored, plan.baseSettings, settings, len(segment.media))
		if err != nil {
			return nil, fmt.Errorf("link validation: %w", err)
		}
	}
	if settings == nil {
		settings = map[string]any{}
	}
	return settings, nil
}

func projectDescriptionSettings(body, delivered string, targets ...map[string]any) {
	for _, values := range targets {
		for _, key := range []string{"description", "video_description"} {
			if value, ok := values[key].(string); ok {
				values[key] = posttext.ProjectEquivalentText(value, body, delivered)
			}
		}
	}
}

// resolveSegmentPoll applies the segment's poll choice. Joined outputs resolve
// every source's poll together; other outputs resolve their own source's poll.
func resolveSegmentPoll(
	plan *deliveryPlan,
	row *models.RenditionSegment,
	canonical []models.PublicationSegment,
	source canonicalSource,
	hasSource bool,
	sourceSettings []map[string]any,
	joinedPoll bool,
	settings map[string]any,
) (string, map[string]any, error) {
	account, rendition := plan.account, plan.rendition
	switch {
	case publicationsource.HasSourceOverrides(row.SourceOverridesJSON) || joinedPoll:
		body := publicationsource.JoinedSourceBody(canonical, row.SourceOverridesJSON, row.BodyOverride)
		return publicationpoll.ResolveJoined(sourceSettings, account.ID, rendition.Platform, rendition.OutputProfile, body, settings)
	case hasSource && source.settings[publicationpoll.SettingsKey] != nil:
		body := source.Body
		if row.BodyOverride != nil {
			body = *row.BodyOverride
		}
		return publicationpoll.Resolve(source.settings, account.ID, rendition.Platform, rendition.OutputProfile, body, settings)
	default:
		return row.Body, settings, nil
	}
}

// normalizedSettings gives resolved settings the JSON value types providers
// read from stored settings, such as float64 numbers and plain maps.
func normalizedSettings(settings map[string]any) (map[string]any, error) {
	data, err := json.Marshal(settings)
	if err != nil {
		return nil, fmt.Errorf("encode delivery settings: %w", err)
	}
	normalized := map[string]any{}
	if err := json.Unmarshal(data, &normalized); err != nil {
		return nil, fmt.Errorf("decode delivery settings: %w", err)
	}
	return normalized, nil
}

func capabilityMedia(attachments []models.MediaAttachment) []capabilities.MediaItem {
	items := make([]capabilities.MediaItem, 0, len(attachments))
	for _, media := range attachments {
		if media.TrashedAt.IsZero() {
			items = append(items, capabilities.MediaItem{ID: media.ID, MimeType: media.MimeType})
		}
	}
	return items
}

// validatePreparedSegment runs every remaining check that can reject an
// output before the first provider write of the rendition.
func (s *Service) validatePreparedSegment(ctx context.Context, plan *deliveryPlan, segment *preparedSegment) error {
	account := plan.account
	if err := s.validatePublicMedia(ctx, plan, segment); err != nil {
		return err
	}
	if validator, ok := plan.provider.(platform.MentionTargetValidator); ok && !plan.legacy {
		request := &platform.PublishRequest{Content: segment.body, Settings: segment.settings}
		if err := s.withFreshToken(ctx, plan.deliveryTarget, func(token string, _ bool) error {
			return validator.ValidateMentionTargets(ctx, token, request)
		}); err != nil {
			return fmt.Errorf("mention validation: %w", err)
		}
	}
	if !plan.legacy {
		required := make([]capabilities.MediaItem, 0, len(segment.media))
		for _, media := range segment.media {
			if media.TrashedAt.IsZero() && media.ProcessingStatus == "ready" {
				required = append(required, capabilities.MediaItem{ID: media.ID, MimeType: media.MimeType})
			}
		}
		if issues := capabilities.ValidateAttachmentRequirement(account.Platform, plan.rendition.OutputProfile, required, segment.settings); len(issues) > 0 {
			return fmt.Errorf("attachment validation: %s", issues[0].Message)
		}
	}
	// Bluesky inspects the stored objects; recovered metadata stays on the
	// prepared media used for the write.
	if strings.EqualFold(account.Platform, "bluesky") {
		if err := s.preflightBlueskyGalleryMedia(ctx, segment.media); err != nil {
			return fmt.Errorf("bluesky gallery preflight: %w", err)
		}
	}
	return s.prepareOutputSettings(ctx, plan, segment)
}

func (s *Service) prepareOutputSettings(ctx context.Context, plan *deliveryPlan, segment *preparedSegment) error {
	account := plan.account
	if account.PublishingConnectionID != "" {
		if issues := capabilities.ZernioSettingsIssues(plan.readiness.capability, segment.settings); len(issues) != 0 {
			return fmt.Errorf("publishing settings: %s", issues[0].Message)
		}
		// Shared authorship metadata (e.g. attachment requirements) is
		// evaluated above and is never part of a remote post.
		delete(segment.settings, "attachment_requirement")
		delete(segment.settings, "text_card")
		// No Zernio output consumes per-file settings. Validation already
		// checked authored options. Ignore null resets and thumbnail metadata.
		segment.mediaSettings = nil
		return nil
	}
	segment.settings = capabilities.NormalizeSegmentOutputSettings(account.Platform, plan.rendition.OutputProfile, plan.rendition.Profile, capabilityMedia(segment.media), plan.destinationMedia, segment.settings)
	for i := range segment.mediaSettings {
		if i < len(segment.media) {
			item := capabilities.MediaItem{ID: segment.media[i].ID, MimeType: segment.media[i].MimeType}
			segment.mediaSettings[i] = capabilities.NormalizeMediaItemSettings(account.Platform, plan.rendition.OutputProfile, plan.rendition.Profile, item, segment.mediaSettings[i])
		}
	}
	if account.Platform == "x" {
		request := &platform.PublishRequest{MediaSettings: segment.mediaSettings}
		if err := s.withFreshToken(ctx, plan.deliveryTarget, func(token string, _ bool) error {
			return s.resolveRenditionTaggedUsers(ctx, plan.publication.WorkspaceID, plan.provider, token, request)
		}); err != nil {
			return err
		}
		segment.mediaSettings = request.MediaSettings
	}
	return nil
}

// loadPlanMedia keeps the attachment order and per-use metadata of both
// storage formats. Published segments still contribute to the destination shape.
func (s *Service) loadPlanMedia(ctx context.Context, plan *deliveryPlan) error {
	ids := make([]string, len(plan.segments))
	segments := make(map[string]*preparedSegment, len(plan.segments))
	for i := range plan.segments {
		segment := &plan.segments[i]
		ids[i] = segment.id
		segments[segment.id] = segment
	}
	query := s.db.NewSelect().
		ColumnExpr("m.alt_text AS context_alt_text, m.thumbnail_timestamp_ms, ma.*").
		Join("JOIN media_attachments AS ma ON ma.id = m.media_id")
	kind := "rendition segment"
	if plan.legacy {
		kind = "rendition"
		query.TableExpr("rendition_media AS m").
			ColumnExpr("m.rendition_id AS context_segment_id").
			Where("m.rendition_id = ?", plan.rendition.ID)
	} else {
		query.TableExpr("rendition_segment_media AS m").
			ColumnExpr("m.rendition_segment_id AS context_segment_id, m.settings_json").
			Where("m.rendition_segment_id IN (?)", bun.List(ids)).
			Order("m.rendition_segment_id ASC")
	}
	var rows []struct {
		SegmentID            string `bun:"context_segment_id"`
		AltText              string `bun:"context_alt_text"`
		ThumbnailTimestampMS int    `bun:"thumbnail_timestamp_ms"`
		SettingsJSON         string `bun:"settings_json"`
		models.MediaAttachment
	}
	if err := query.Order("m.display_order ASC").Scan(ctx, &rows); err != nil {
		return fmt.Errorf("fetching %s media: %w", kind, err)
	}
	for _, row := range rows {
		segment := segments[row.SegmentID]
		segment.media = append(segment.media, row.MediaAttachment)
		segment.altTexts = append(segment.altTexts, textutil.FirstNonEmptyRaw(row.AltText, row.MediaAttachment.AltText))
		itemSettings, err := settingx.DecodePersisted[any](row.SettingsJSON, "rendition segment media settings")
		if err != nil {
			return err
		}
		if itemSettings == nil {
			itemSettings = map[string]any{}
		}
		if row.ThumbnailTimestampMS > 0 {
			itemSettings["thumbnail_timestamp_ms"] = row.ThumbnailTimestampMS
		}
		segment.mediaSettings = append(segment.mediaSettings, itemSettings)
	}
	for i := range plan.segments {
		plan.destinationMedia = append(plan.destinationMedia, capabilityMedia(plan.segments[i].media)...)
	}
	return nil
}
