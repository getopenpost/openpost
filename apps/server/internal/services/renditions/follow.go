package renditions

import (
	"maps"
	"slices"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationpoll"
	"github.com/openpost/backend/internal/services/publicationsource"
)

// Follow brings a stored version up to date after the shared content changed.
// It asks for the version again with only what the account decided for itself,
// so an edit of the shared post and a save of that account give one result.
// Before holds the shared content that the stored version was made from.
func (a *Authoring) Follow(before *Authoring, stored Variant) (Variant, error) {
	account, ok := a.Accounts[stored.SocialAccountID]
	if !ok || len(stored.Outputs) == 0 || len(before.Sources) == 0 {
		return stored, nil
	}
	input := before.restate(account, stored)
	next := *a
	// Text an account wrote stays as written. A mention added to the shared
	// post is not a reason to ask about it.
	next.settled = true
	input.Segments = next.carry(before, account, input)
	variant, err := next.derive(account, stored.TargetKey, input)
	if err != nil {
		return Variant{}, err
	}
	variant.Position = stored.Position
	variant.Adopt(stored)
	return variant, nil
}

// restate describes a stored version the way its owner would ask for it: its
// own decisions, and nothing that was worked out from the shared content.
func (a *Authoring) restate(account models.SocialAccount, stored Variant) VariantInput {
	locked := stored.FormatLocked
	input := VariantInput{
		SocialAccountID: stored.SocialAccountID, TargetKey: stored.TargetKey, Profile: stored.Profile,
		FormatLocked: &locked, Settings: decodeSettings(stored.SettingsJSON),
	}
	first := a.Sources[0]
	if stored.Title != capabilities.DestinationTitle(stored.Platform, a.Publication.Title, first.Title) {
		input.Title = stored.Title
	}
	if stored.Description != first.Description {
		input.Description = stored.Description
	}
	if !stored.ScheduleOverride.IsZero() {
		at := stored.ScheduleOverride
		input.ScheduleOverride = &at
	}
	for _, output := range stored.Outputs {
		input.Segments = append(input.Segments, a.restateOutput(stored, output))
	}
	// An unlocked format was chosen for the content of that moment. It may
	// change with the content, unless someone picked another one.
	if locked || a.resolveFormat(account, input).OutputProfile != stored.OutputProfile {
		input.OutputProfile = stored.OutputProfile
	}
	return input
}

func (a *Authoring) restateOutput(stored Variant, output Output) OutputInput {
	overrides := ReadSourceOverrides(output.SourceOverridesJSON)
	joined := joins(len(stored.Outputs), len(a.Sources)) || len(overrides) > 0
	index, found := a.findSource(output.PublicationSegmentID)
	settings := decodeSettings(output.SettingsJSON)
	hasPoll := false
	for i, source := range a.Sources {
		if !joined && (!found || i != index) {
			continue
		}
		shared := decodeSettings(source.SettingsJSON)
		hasPoll = hasPoll || shared[publicationpoll.SettingsKey] != nil
		settings = publicationpoll.AuthoredDestinationSettings(shared, stored.SocialAccountID, settings)
		settings = publicationlink.AuthoredDestinationSettings(shared, stored.SocialAccountID, settings)
	}
	input := OutputInput{
		PublicationSegmentID: output.PublicationSegmentID, SourceOverrides: overrides, Settings: settings,
		BodyOverride: output.BodyOverride, TitleOverride: output.TitleOverride,
		DescriptionOverride: output.DescriptionOverride, URLOverride: output.URLOverride,
	}
	if len(overrides) > 0 {
		// The text and media of the whole output only add these up.
		input.BodyOverride = nil
		return input
	}
	inherited := output.MediaInherited
	input.MediaInherited = &inherited
	if !inherited {
		input.Media = attachedMedia(output)
	}
	if input.BodyOverride == nil && !joined && !hasPoll && found && output.Body != a.Sources[index].Body {
		// Old versions kept their own text without saying so.
		body := output.Body
		input.BodyOverride = &body
	}
	return input
}

func attachedMedia(output Output) []MediaInput {
	attachments := output.Attachments()
	media := make([]MediaInput, 0, len(attachments))
	for _, row := range attachments {
		media = append(media, MediaInput{
			MediaID: row.MediaID, Role: row.Role, AltText: row.AltText,
			ThumbnailTimestampMS: row.ThumbnailTimestampMS, Settings: decodeSettings(row.SettingsJSON),
		})
	}
	return media
}

// carry moves the decisions of an account onto new shared content.
func (a *Authoring) carry(before *Authoring, account models.SocialAccount, input VariantInput) []OutputInput {
	outputs := input.Segments
	if joins(len(outputs), len(before.Sources)) || len(outputs[0].SourceOverrides) > 0 {
		return a.carryJoined(before, account, input)
	}
	mirrors := slices.EqualFunc(outputs, before.Sources, func(output OutputInput, source Source) bool {
		return output.PublicationSegmentID == source.ID
	})
	kept := slices.DeleteFunc(slices.Clone(outputs), func(output OutputInput) bool {
		_, found := a.findSource(output.PublicationSegmentID)
		return !found
	})
	// An account that chose its own posts keeps that choice. One output for
	// several sources would mean that it joins them, which nobody asked for.
	if !mirrors && len(kept) > 0 && !joins(len(kept), len(a.Sources)) {
		return kept
	}
	mirrored := a.mirror(kept)
	if len(before.Sources) > 1 || len(a.Sources) == 1 {
		return mirrored
	}
	input.Segments = mirrored
	if a.resolveFormat(account, input).SegmentStrategy != "join" {
		return mirrored
	}
	return []OutputInput{a.joinDecisions(mirrored)}
}

// mirror gives an account one output per source, in order.
func (a *Authoring) mirror(outputs []OutputInput) []OutputInput {
	mirrored := make([]OutputInput, 0, len(a.Sources))
	for _, source := range a.Sources {
		index := slices.IndexFunc(outputs, func(output OutputInput) bool { return output.PublicationSegmentID == source.ID })
		if index < 0 {
			mirrored = append(mirrored, OutputInput{PublicationSegmentID: source.ID})
			continue
		}
		mirrored = append(mirrored, outputs[index])
	}
	return mirrored
}

func (a *Authoring) carryJoined(before *Authoring, account models.SocialAccount, input VariantInput) []OutputInput {
	joined := input.Segments[0]
	_, found := a.findSource(joined.PublicationSegmentID)
	if !found || joined.PublicationSegmentID == before.Sources[0].ID {
		joined.PublicationSegmentID = a.Sources[0].ID
	}
	joined.SourceOverrides = slices.DeleteFunc(slices.Clone(joined.SourceOverrides), func(override SourceOverride) bool {
		_, found := a.findSource(override.PublicationSegmentID)
		return !found
	})
	if len(joined.SourceOverrides) == 0 {
		if len(input.Segments[0].SourceOverrides) > 0 {
			joined.MediaInherited = nil
		}
		return []OutputInput{joined}
	}
	input.Segments = []OutputInput{joined}
	if len(a.Sources) > 1 && a.resolveFormat(account, input).SegmentStrategy == "join" {
		return input.Segments
	}
	// The post no longer joins anything, so each source takes its own part.
	outputs := make([]OutputInput, 0, len(joined.SourceOverrides))
	comment, settings := splitComment(joined.Settings)
	for _, override := range joined.SourceOverrides {
		output := OutputInput{PublicationSegmentID: override.PublicationSegmentID, BodyOverride: override.BodyOverride, Settings: withMentions(settings, override.Mentions)}
		if override.PublicationSegmentID == joined.PublicationSegmentID {
			output.TitleOverride, output.DescriptionOverride, output.URLOverride = joined.TitleOverride, joined.DescriptionOverride, joined.URLOverride
		}
		if !override.MediaInherited {
			output.MediaInherited, output.Media = new(bool), override.Media
		}
		outputs = append(outputs, output)
	}
	outputs = a.mirror(outputs)
	if comment != "" {
		outputs[0].Settings = withComment(outputs[0].Settings, comment)
	}
	return outputs
}

// joinDecisions turns one output per source into one that joins them.
func (a *Authoring) joinDecisions(outputs []OutputInput) OutputInput {
	joined := outputs[0]
	joined.Body, joined.BodyOverride, joined.Media, joined.MediaInherited = "", nil, nil, nil
	joined.Settings = withMentions(joinComments(outputs), nil)
	joined.SourceOverrides = nil
	for _, output := range outputs {
		inherited := output.MediaInherited == nil || *output.MediaInherited
		if output.BodyOverride == nil && inherited {
			continue
		}
		mentions, _ := posttext.Read(output.Settings)
		joined.SourceOverrides = append(joined.SourceOverrides, SourceOverride{
			PublicationSegmentID: output.PublicationSegmentID, BodyOverride: output.BodyOverride,
			Mentions: mentions, MediaInherited: inherited, Media: output.Media,
		})
	}
	return joined
}

func withMentions(settings map[string]any, mentions *posttext.Mentions) map[string]any {
	next := maps.Clone(settings)
	delete(next, posttext.SettingsKey)
	if mentions == nil {
		return next
	}
	if next == nil {
		next = map[string]any{}
	}
	next[posttext.SettingsKey] = mentions
	return next
}

// KeepMentions restores what a client left out of a version it sent back.
// Clients that only know plain text echo it without the people selected in
// it, and get an error only where the text no longer says who was meant.
func (a *Authoring) KeepMentions(before *Authoring, input *VariantInput, stored Variant) error {
	account := a.Accounts[stored.SocialAccountID]
	joined := joins(len(stored.Outputs), len(before.Sources))
	input.Segments = foldComments(account.Platform, input.Segments)
	for index, old := range stored.Outputs {
		if len(input.Segments) == 0 {
			if index == 0 {
				input.Body = before.unprojected(OutputInput{Body: input.Body}, old, account, joined).Body
			}
			if err := requireNoSelectedMentions(old); err != nil {
				return invalidErr(err)
			}
			continue
		}
		for i := range input.Segments {
			next := &input.Segments[i]
			same := index == i
			if next.PublicationSegmentID != "" {
				same = next.PublicationSegmentID == old.PublicationSegmentID
			}
			if !same {
				continue
			}
			if err := keepCaptionMentions(input, next, old, account); err != nil {
				return invalidErr(err)
			}
			*next = before.unprojected(*next, old, account, joined)
			if err := before.keepOwnMentions(next, old, joined); err != nil {
				return invalidErr(err)
			}
			if err := keepJoinedMentions(next.SourceOverrides, ReadSourceOverrides(old.SourceOverridesJSON)); err != nil {
				return invalidErr(err)
			}
		}
	}
	return nil
}

// unprojected recognizes text as a network would show it. Plain clients read
// that text and send it back, which is not a decision to write their own.
func (a *Authoring) unprojected(input OutputInput, old Output, account models.SocialAccount, joined bool) OutputInput {
	if input.BodyOverride != nil || input.Body == "" {
		return input
	}
	if _, explicit := input.Settings[posttext.SettingsKey]; explicit {
		return input
	}
	sources, settings := SourceRows(a.Sources), decodeSettings(old.SettingsJSON)
	authored, _, err := publicationsource.ResolveMentions(sources, old.PublicationSegmentID, old.SourceOverridesJSON, old.BodyOverride, settings, joined)
	if err != nil {
		return input
	}
	outgoing, projection, err := publicationsource.ResolveOutgoing(sources, old.PublicationSegmentID, old.SourceOverridesJSON, old.BodyOverride, settings, joined, account.ID)
	if err != nil {
		return input
	}
	projected, _, err := posttext.ForDestination(outgoing, account.Platform, account.InstanceURL, projection)
	if err != nil || projected == authored || input.Body != projected {
		return input
	}
	input.Body, input.BodyOverride = "", old.BodyOverride
	if len(input.SourceOverrides) == 0 {
		input.SourceOverrides = ReadSourceOverrides(old.SourceOverridesJSON)
	}
	return input
}

func (a *Authoring) keepOwnMentions(next *OutputInput, old Output, joined bool) error {
	if old.BodyOverride == nil || len(next.SourceOverrides) > 0 {
		return nil
	}
	body := next.Body
	if next.BodyOverride != nil {
		body = *next.BodyOverride
	} else if body == "" {
		return nil // The account went back to the shared text.
	}
	previous, projection, err := publicationsource.ResolveMentions(SourceRows(a.Sources), old.PublicationSegmentID, old.SourceOverridesJSON, old.BodyOverride, decodeSettings(old.SettingsJSON), joined)
	if err != nil {
		return err
	}
	settings := map[string]any{}
	if projection != nil {
		settings[posttext.SettingsKey] = &projection.Mentions
	}
	next.Settings, err = posttext.PreserveSettings(previous, body, settings, next.Settings)
	return err
}

func keepJoinedMentions(next, previous []SourceOverride) error {
	for i := range next {
		override := &next[i]
		if override.BodyOverride == nil || override.Mentions != nil {
			continue
		}
		index := slices.IndexFunc(previous, func(old SourceOverride) bool {
			return old.PublicationSegmentID == override.PublicationSegmentID && old.BodyOverride != nil
		})
		if index < 0 {
			continue
		}
		mentions, err := posttext.Remap(*previous[index].BodyOverride, *override.BodyOverride, previous[index].Mentions)
		if err != nil {
			return err
		}
		override.Mentions = mentions
	}
	return nil
}

func requireNoSelectedMentions(old Output) error {
	selected := func(mentions *posttext.Mentions) bool { return mentions != nil && len(mentions.Spans) > 0 }
	settings, overrides := decodeSettings(old.SettingsJSON), ReadSourceOverrides(old.SourceOverridesJSON)
	mentions, err := posttext.Read(settings)
	if err != nil {
		return err
	}
	caption, err := publicationsource.ReadCaptionMentions(settings)
	if err != nil {
		return err
	}
	if caption != nil && selected(caption.Mentions) || old.BodyOverride != nil && len(overrides) == 0 && selected(mentions) ||
		slices.ContainsFunc(overrides, func(override SourceOverride) bool { return selected(override.Mentions) }) {
		return posttext.ErrMetadataRequired
	}
	return nil
}

func keepCaptionMentions(input *VariantInput, next *OutputInput, old Output, account models.SocialAccount) error {
	if _, explicit := next.Settings[publicationsource.CaptionMentionsKey]; explicit {
		return nil
	}
	settings := decodeSettings(old.SettingsJSON)
	caption, err := publicationsource.ReadCaptionMentions(settings)
	if err != nil || caption == nil {
		return err
	}
	body := caption.Body
	if actual, present := input.Settings[caption.Field]; present {
		text, ok := actual.(string)
		if !ok {
			return posttext.ErrInvalid
		}
		body = text
	} else if next.Description != "" {
		body = next.Description
	}
	_, projected, err := publicationsource.DeliveryCaption(settings, account.Platform, account.InstanceURL)
	if err != nil {
		return err
	}
	if body == projected {
		body = caption.Body
	}
	if caption.Mentions, err = posttext.Remap(caption.Body, body, caption.Mentions); err != nil {
		return err
	}
	caption.Body = body
	if input.Settings == nil {
		input.Settings = map[string]any{}
	}
	input.Settings[caption.Field] = body
	next.Description = body
	if next.Settings == nil {
		next.Settings = map[string]any{}
	}
	next.Settings[publicationsource.CaptionMentionsKey] = caption
	return nil
}
