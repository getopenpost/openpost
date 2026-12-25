package renditions

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationauth"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationpoll"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/textcards"
	"github.com/openpost/backend/internal/textutil"
)

// Authoring turns what someone asked for into the versions their accounts
// get. It holds the shared content those versions follow and never reads the
// database, so every caller gets the same answer for the same post.
type Authoring struct {
	Publication *models.Publication
	Sources     []Source
	// References are the client's own names for the sources, in the same
	// order. A create request has no server IDs to refer to yet.
	References []string
	// DefaultMedia is attached to the first post of accounts without their own.
	DefaultMedia []MediaInput
	Accounts     map[string]models.SocialAccount
	Media        map[string]models.MediaAttachment
	// Resolve picks a format from stored capabilities. Saving never asks a network.
	Resolve func(models.SocialAccount, capabilities.ResolveInput) capabilities.ResolvedCapability
	// settled versions were accepted before. Their own text is not questioned.
	settled bool
}

func invalid(message string) error { return invalidErr(errors.New(message)) }

func invalidErr(err error) error {
	return publications.NewError(publications.ErrorInvalidInput, err)
}

// TargetKey names the destination inside an account, such as a Pinterest board.
func TargetKey(account models.SocialAccount, requested string, settings map[string]any) (string, error) {
	return platform.ResolveTargetKey(account.Platform, publicationauth.TargetKey(account), requested, settings)
}

// Variants derives every requested version in order.
func (a *Authoring) Variants(inputs []VariantInput) ([]Variant, error) {
	variants := make([]Variant, 0, len(inputs))
	seen := make(map[Target]bool, len(inputs))
	for position, input := range inputs {
		variant, err := a.Variant(input)
		if err != nil {
			return nil, err
		}
		if seen[variant.Target()] {
			return nil, invalid("The same account is selected twice. Remove one.")
		}
		seen[variant.Target()] = true
		variant.Position = position
		variants = append(variants, variant)
	}
	return variants, nil
}

// CheckInputs refuses requests that no stored version could contain.
func (a *Authoring) CheckInputs(inputs []VariantInput, now time.Time) error {
	for _, input := range inputs {
		media := [][]MediaInput{input.Media}
		for _, output := range input.Segments {
			media = append(media, output.Media)
			for _, source := range output.SourceOverrides {
				media = append(media, source.Media)
			}
		}
		for _, items := range media {
			if err := CheckMediaRoles(items); err != nil {
				return err
			}
		}
		account, ok := a.Accounts[input.SocialAccountID]
		if !ok {
			return invalid("One of these accounts is disconnected or belongs to another workspace. Reconnect it or remove it from the post.")
		}
		if account.Platform == capabilities.ProviderWhatsApp {
			return invalid("WhatsApp is available for messages only.")
		}
		if input.ScheduleOverride != nil && input.ScheduleOverride.Before(now) {
			return invalid("One account has its own time, and it is in the past. Pick a later time.")
		}
	}
	return nil
}

// CheckMediaRoles keeps generated cards out of what someone attaches.
func CheckMediaRoles(media []MediaInput) error {
	for _, item := range media {
		if item.Role == textcards.MediaRole {
			return invalid("text_card is a generated media role. Configure text_card in destination settings instead.")
		}
	}
	return nil
}

// Variant derives one account's version.
func (a *Authoring) Variant(input VariantInput) (Variant, error) {
	account, ok := a.Accounts[input.SocialAccountID]
	if !ok {
		return Variant{}, invalid("One of these accounts is disconnected or belongs to another workspace. Reconnect it or remove it from the post.")
	}
	targetKey, err := TargetKey(account, input.TargetKey, input.Settings)
	if err != nil {
		return Variant{}, invalidErr(err)
	}
	return a.derive(account, targetKey, input)
}

func (a *Authoring) derive(account models.SocialAccount, targetKey string, input VariantInput) (Variant, error) {
	if len(a.Sources) == 0 {
		return Variant{}, invalid("rendition segment does not match a canonical publication segment")
	}
	input.Segments = foldComments(account.Platform, input.Segments)
	resolved := a.resolveFormat(account, input)
	formatLocked := strings.TrimSpace(input.OutputProfile) != ""
	if input.FormatLocked != nil {
		formatLocked = *input.FormatLocked
	}
	first := a.Sources[0]
	_, title := TextOverride(nil, input.Title, first.Title)
	_, description := TextOverride(nil, input.Description, first.Description)
	variant := Variant{Rendition: models.Rendition{
		PublicationID:   a.Publication.ID,
		SocialAccountID: input.SocialAccountID,
		TargetKey:       targetKey,
		Platform:        account.Platform,
		// Unlocked formats follow the current source shape. Requested output
		// profiles are preserved by the resolver, including when their source
		// becomes invalid.
		Profile:       textutil.FirstNonEmpty(resolved.Profile, input.Profile, a.Publication.ContentProfile),
		OutputProfile: textutil.FirstNonEmpty(input.OutputProfile, resolved.OutputProfile, account.Platform+".post"),
		FormatLocked:  formatLocked,
		Title:         capabilities.DestinationTitle(account.Platform, a.Publication.Title, title),
		Description:   description,
		SettingsJSON:  encodeSettings(input.Settings),
		Status:        a.pendingStatus(),
	}}
	if input.ScheduleOverride != nil {
		variant.ScheduleOverride = input.ScheduleOverride.UTC().Truncate(time.Microsecond)
	}
	outputs, err := a.outputInputs(input, resolved.SegmentStrategy == "join")
	if err != nil {
		return Variant{}, err
	}
	for position, outputInput := range outputs {
		output, err := a.output(variant.Rendition, input.Settings, outputInput, position, len(outputs))
		if err != nil {
			return Variant{}, err
		}
		variant.Outputs = append(variant.Outputs, output)
	}
	variant.Body = variant.Outputs[0].Body
	return variant, nil
}

func (a *Authoring) pendingStatus() string {
	if a.Publication.Status == models.PublicationStatusScheduled {
		return models.RenditionStatusScheduled
	}
	return models.RenditionStatusDraft
}

// outputInputs decides which posts an account publishes: the ones it asked
// for, one post that joins the thread, or one per source.
func (a *Authoring) outputInputs(input VariantInput, join bool) ([]OutputInput, error) {
	outputs := input.Segments
	join = join && len(a.Sources) > 1
	switch {
	case len(outputs) == 0 && join:
		outputs = []OutputInput{{
			PublicationSegmentID: a.Sources[0].ID,
			Body:                 input.Body, Title: input.Title, Description: input.Description, Media: input.Media,
		}}
	case len(outputs) == 0:
		outputs = make([]OutputInput, len(a.Sources))
		for i, source := range a.Sources {
			outputs[i].PublicationSegmentID = source.ID
		}
		outputs[0].Body, outputs[0].Title, outputs[0].Description = input.Body, input.Title, input.Description
		if outputs[0].Media = input.Media; len(input.Media) == 0 {
			outputs[0].Media = a.DefaultMedia
		}
	case join && len(outputs) > 1 && CardsEnabled(encodeSettings(input.Settings)):
		joined, err := a.joinOutputs(outputs)
		if err != nil {
			return nil, err
		}
		outputs = []OutputInput{joined}
	}
	for position, output := range outputs {
		if len(output.SourceOverrides) > 0 && (position != 0 || !join) {
			return nil, invalid("source overrides belong to the first joined destination output")
		}
	}
	return outputs, nil
}

// output derives one post of an account: its own decisions where it made any,
// the shared content everywhere else.
//
//nolint:gocyclo // Text, mentions, polls, links and media of one output resolve in this order.
func (a *Authoring) output(rendition models.Rendition, destination map[string]any, input OutputInput, position, outputCount int) (Output, error) {
	index, found := a.sourceFor(position, input.PublicationSegmentID)
	if !found {
		return Output{}, invalid("rendition segment does not match a canonical publication segment")
	}
	source, sourceRows := a.Sources[index], SourceRows(a.Sources)
	if len(input.SourceOverrides) > 0 {
		var err error
		if input, err = a.resolveSourceOverrides(input); err != nil {
			return Output{}, err
		}
	}
	joinsAll := joins(outputCount, len(a.Sources))
	joined := joinsAll || len(input.SourceOverrides) > 0
	sharedBody := source.Body
	if joined {
		sharedBody = joinedBody(a.Sources)
	}
	bodyOverride, _ := TextOverride(input.BodyOverride, input.Body, sharedBody)
	titleOverride, title := TextOverride(input.TitleOverride, input.Title, source.Title)
	descriptionOverride, description := TextOverride(input.DescriptionOverride, input.Description, source.Description)
	urlOverride, url := TextOverride(input.URLOverride, input.URL, source.URL)

	settings, bodyOverride, err := a.destinationMentions(input, sourceRows, source.ID, bodyOverride, joinsAll)
	if err != nil {
		return Output{}, invalidErr(err)
	}
	if err := checkCaption(settings, destination, rendition.Platform); err != nil {
		return Output{}, invalidErr(err)
	}
	authored := publicationsource.AuthoredBody(source.PublicationSegment, sourceRows, encodeSourceOverrides(input.SourceOverrides), bodyOverride, joinsAll)

	shared := sourceMedia(source)
	switch {
	case len(input.SourceOverrides) > 0:
		shared = input.Media
	case joinsAll:
		shared = joinedMedia(a.Sources)
	}
	mediaInherited := inheritsMedia(input, shared)
	media := input.Media
	if mediaInherited {
		media = shared
	}

	// Drafts keep incomplete poll and link choices. Validation and delivery
	// report them, so their errors are not a reason to refuse a save.
	sourceSettings := decodeSettings(source.SettingsJSON)
	var body string
	if joined {
		body, settings, _ = publicationpoll.ResolveJoined(pollSources(a.Sources), rendition.SocialAccountID, rendition.Platform, rendition.OutputProfile, authored, settings)
	} else {
		body, settings, _ = publicationpoll.Resolve(sourceSettings, rendition.SocialAccountID, rendition.Platform, rendition.OutputProfile, authored, settings)
	}
	settings, _ = publicationlink.ResolveEffective(sourceSettings, rendition.SocialAccountID, rendition.Platform, authored, destination, settings, len(media))

	output := Output{RenditionSegment: models.RenditionSegment{
		PublicationSegmentID: source.ID,
		SourceOverridesJSON:  encodeSourceOverrides(input.SourceOverrides),
		Position:             position,
		Body:                 body,
		Title:                title,
		Description:          description,
		URL:                  url,
		BodyOverride:         bodyOverride,
		TitleOverride:        titleOverride,
		DescriptionOverride:  descriptionOverride,
		URLOverride:          urlOverride,
		MediaInherited:       mediaInherited,
		SettingsJSON:         encodeSettings(settings),
		Status:               rendition.Status,
	}}
	for order, item := range uniqueMedia(media) {
		output.Media = append(output.Media, models.RenditionSegmentMedia{
			MediaID: item.MediaID, Role: mediaRole(item.Role), DisplayOrder: order, AltText: item.AltText,
			ThumbnailTimestampMS: item.ThumbnailTimestampMS, SettingsJSON: encodeSettings(item.Settings),
		})
	}
	return output, nil
}

// TextOverride separates what an account wrote itself from the text it
// shares. Older clients send plain text; it counts as their own only when it
// differs from the shared text.
func TextOverride(explicit *string, plain, shared string) (*string, string) {
	if explicit != nil {
		value := *explicit
		return &value, value
	}
	if plain != "" && plain != shared {
		return &plain, plain
	}
	return nil, shared
}

// inheritsMedia follows an explicit choice, and otherwise treats missing or
// identical media as the shared media.
func inheritsMedia(input OutputInput, shared []MediaInput) bool {
	if input.MediaInherited != nil {
		return *input.MediaInherited
	}
	return len(input.Media) == 0 || sameMedia(input.Media, shared)
}

func sameMedia(left, right []MediaInput) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i].MediaID != right[i].MediaID || mediaRole(left[i].Role) != mediaRole(right[i].Role) ||
			left[i].AltText != right[i].AltText || left[i].ThumbnailTimestampMS != right[i].ThumbnailTimestampMS ||
			encodeSettings(left[i].Settings) != encodeSettings(right[i].Settings) {
			return false
		}
	}
	return true
}

func pollSources(sources []Source) []map[string]any {
	settings := make([]map[string]any, len(sources))
	for i, source := range sources {
		settings[i] = decodeSettings(source.SettingsJSON)
	}
	return settings
}

// findSource resolves a server ID, or the client's own reference to it.
func (a *Authoring) findSource(reference string) (int, bool) {
	if reference == "" {
		return 0, false
	}
	for i, source := range a.Sources {
		if source.ID == reference || i < len(a.References) && a.References[i] == reference {
			return i, true
		}
	}
	return 0, false
}

// sourceFor resolves a reference, or the source at the same position for
// clients that do not name one.
func (a *Authoring) sourceFor(position int, reference string) (int, bool) {
	if index, found := a.findSource(reference); found {
		return index, true
	}
	return position, position < len(a.Sources)
}

// resolveFormat asks the capability catalog which format fits what this
// account would publish.
func (a *Authoring) resolveFormat(account models.SocialAccount, input VariantInput) capabilities.ResolvedCapability {
	outputs := input.Segments
	if len(outputs) == 0 {
		outputs = make([]OutputInput, len(a.Sources))
		if len(outputs) > 0 {
			outputs[0] = OutputInput{Body: input.Body, Title: input.Title, Media: input.Media}
		}
	}
	segments := make([]capabilities.ResolveSegment, 0, len(outputs))
	for position, output := range outputs {
		var source Source
		if index, found := a.sourceFor(position, output.PublicationSegmentID); found {
			source = a.Sources[index]
		}
		if len(output.SourceOverrides) > 0 {
			// An invalid override is refused when the output is derived.
			if resolved, err := a.resolveSourceOverrides(output); err == nil {
				output = resolved
			}
		}
		body, shared := source.Body, sourceMedia(source)
		if joins(len(outputs), len(a.Sources)) {
			body, shared = joinedBody(a.Sources), joinedMedia(a.Sources)
		}
		media := output.Media
		if len(output.SourceOverrides) == 0 && inheritsMedia(output, shared) {
			media = shared
		}
		_, body = TextOverride(output.BodyOverride, output.Body, body)
		_, title := TextOverride(output.TitleOverride, output.Title, source.Title)
		_, url := TextOverride(output.URLOverride, output.URL, source.URL)
		segments = append(segments, capabilities.ResolveSegment{
			ID: textutil.FirstNonEmpty(source.ID, fmt.Sprintf("segment-%d", position+1)), Body: body, Title: title, URL: url, Media: a.mediaItems(media),
		})
	}
	resolve := capabilities.ResolveInput{
		DestinationSegmentCount: len(input.Segments),
		Intent:                  a.Publication.Intent,
		CreationPreset:          textutil.FirstNonEmpty(a.Publication.CreationPreset, a.Publication.Intent),
		RequestedOutputProfile:  input.OutputProfile,
		SourceURL:               a.Publication.SourceURL,
		Segments:                segments,
		Settings:                input.Settings,
	}
	// Source overrides still describe a joined authored inventory, even though
	// their effective text and media have already been projected above.
	if len(input.Segments) == 1 && len(input.Segments[0].SourceOverrides) > 0 {
		for _, source := range a.Sources[1:] {
			resolve.Segments = append(resolve.Segments, capabilities.ResolveSegment{ID: source.ID})
		}
	}
	return a.Resolve(account, resolve)
}

func (a *Authoring) mediaItems(media []MediaInput) []capabilities.MediaItem {
	items := make([]capabilities.MediaItem, 0, len(media))
	for _, item := range uniqueMedia(media) {
		if item.MediaID == "" {
			continue
		}
		row := a.Media[item.MediaID]
		items = append(items, capabilities.MediaItem{
			ID: row.ID, MimeType: row.MimeType, Size: row.Size, Width: row.Width, Height: row.Height, DurationMS: row.DurationMS,
			AnalysisStatus: row.AnalysisStatus, AnalysisError: row.AnalysisError,
			PublicURLReady: row.PublicURLReady, PublicURLStatus: row.PublicURLStatus, PublicURLError: row.PublicURLError,
		})
	}
	return items
}

// CardsEnabled reports whether a destination asked for text cards.
func CardsEnabled(settingsJSON string) bool {
	mode, _ := decodeSettings(settingsJSON)["text_card"].(string)
	return strings.TrimSpace(mode) != "" && mode != "off"
}

func checkCaption(settings, destination map[string]any, provider string) error {
	caption, err := publicationsource.ReadCaptionMentions(settings)
	if err != nil || caption == nil {
		return err
	}
	if _, _, err := publicationsource.DeliveryCaption(settings, provider, ""); err != nil {
		return err
	}
	if actual, ok := destination[caption.Field].(string); !ok || actual != caption.Body {
		return errors.New("caption annotations must match the authored native caption setting")
	}
	return nil
}

var errReservedMentions = errors.New("provider mention projections cannot be authored")

// destinationMentions decides which mentions belong to an account's own text.
func (a *Authoring) destinationMentions(input OutputInput, sources []models.PublicationSegment, sourceID string, body *string, joined bool) (map[string]any, *string, error) {
	settings := map[string]any(input.Settings)
	if _, reserved := settings[posttext.NativeSettingsKey]; reserved {
		return nil, nil, errReservedMentions
	}
	_, explicit := settings[posttext.SettingsKey]
	if body != nil && len(input.SourceOverrides) == 0 && !explicit && !a.settled {
		// Independent text keeps the mentions it still contains.
		shared, projection, err := publicationsource.ResolveMentions(sources, sourceID, "", nil, nil, joined)
		if err != nil {
			return nil, nil, err
		}
		if projection != nil {
			if settings, err = posttext.PreserveSettings(shared, *body, map[string]any{posttext.SettingsKey: &projection.Mentions}, settings); err != nil {
				return nil, nil, err
			}
		}
	}
	mentions, err := posttext.Read(settings)
	if err != nil || mentions == nil {
		return settings, body, err
	}
	if len(input.SourceOverrides) > 0 {
		return nil, nil, errors.New("choose mentions on each joined source instead of the whole output")
	}
	authored := publicationsource.AuthoredBody(sourceByID(sources, sourceID), sources, "", body, joined)
	if err := posttext.Validate(authored, mentions); err != nil {
		return nil, nil, err
	}
	next := make(map[string]any, len(settings))
	for key, value := range settings {
		next[key] = value
	}
	next[posttext.SettingsKey] = mentions
	return next, &authored, nil
}

func sourceByID(sources []models.PublicationSegment, id string) models.PublicationSegment {
	for _, source := range sources {
		if source.ID == id {
			return source
		}
	}
	return models.PublicationSegment{}
}
