// Package outgoing works out what an account sends: the text, title,
// description and settings of each of its posts once polls, links, mentions
// and tracked links are in place. The check before publishing and the publish
// itself both start here, so what passes the check is what goes out.
package outgoing

import (
	"encoding/json"
	"fmt"
	"maps"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/publicationlink"
	"github.com/openpost/backend/internal/services/publicationpoll"
	"github.com/openpost/backend/internal/services/publicationsource"
	"github.com/openpost/backend/internal/settingx"
	"github.com/openpost/backend/internal/textutil"
)

// Source is the shared content every account starts from.
type Source struct {
	segments []models.PublicationSegment
	settings []map[string]any
	hasPoll  bool
}

func NewSource(segments []models.PublicationSegment) (Source, error) {
	source := Source{segments: segments, settings: make([]map[string]any, len(segments))}
	for i, segment := range segments {
		settings, err := settingx.DecodePersisted[any](segment.SettingsJSON, "publication segment settings")
		if err != nil {
			return Source{}, err
		}
		source.settings[i] = settings
		source.hasPoll = source.hasPoll || settings[publicationpoll.SettingsKey] != nil
	}
	return source, nil
}

// Version is one account's version of a post.
type Version struct {
	// PostName is the name of the whole post, sent where a network needs a title.
	PostName  string
	Rendition *models.Rendition
	Account   *models.SocialAccount
	Settings  map[string]any
	// Posts is how many posts the version sends.
	Posts int
}

// connected reports whether another service publishes for the account.
func (version Version) connected() bool { return version.Account.PublishingConnectionID != "" }

// Post is one post of a version, ready to send.
type Post struct {
	Body        string
	Title       string
	Description string
	// Settings are the account's settings with the post's own on top.
	// posttext.NativeSettingsKey holds the selected mentions.
	Settings map[string]any
}

// Part names what could not be worked out.
type Part string

const (
	PartPoll       Part = "poll"
	PartJoinedPoll Part = "joined poll"
	PartLink       Part = "link"
	PartText       Part = "text"
	PartMentions   Part = "mention"
	PartCaption    Part = "caption mention"
)

// Error says which part of a post cannot be sent as it is.
type Error struct {
	Part Part
	Err  error
}

func (e *Error) Error() string {
	if e.Part == PartPoll || e.Part == PartJoinedPoll {
		return e.Err.Error()
	}
	return fmt.Sprintf("%s validation: %v", e.Part, e.Err)
}

func (e *Error) Unwrap() error { return e.Err }

// Stored is a post exactly as it was saved. Versions from before posts had
// their own rows go out this way.
func (version Version) Stored(row models.RenditionSegment, settings map[string]any) Post {
	rendition := version.Rendition
	return Post{
		Body:        row.Body,
		Title:       capabilities.DestinationTitle(rendition.Platform, version.PostName, row.Title, rendition.Title),
		Description: textutil.FirstNonEmptyRaw(row.Description, rendition.Description),
		Settings:    withOwn(version.Settings, settings),
	}
}

// Post resolves one post of a version. settings are the post's own; attached is
// how many files go out with it.
func (source Source) Post(version Version, row models.RenditionSegment, settings map[string]any, attached int) (Post, error) {
	rendition, account := version.Rendition, version.Account
	// A single post that carries several sources joins them.
	joined := version.Posts == 1 && len(source.segments) > 1
	body, settings, err := source.poll(version, row, settings, joined)
	if err != nil {
		return Post{}, err
	}
	if settings, err = source.link(version, row, settings, joined, attached); err != nil {
		return Post{}, err
	}
	delivered, projection, err := publicationsource.DeliveryText(source.segments, row.PublicationSegmentID, row.SourceOverridesJSON, row.BodyOverride, settings, joined, body, rendition.Platform, account.InstanceURL, account.ID)
	if err != nil {
		return Post{}, &Error{Part: PartMentions, Err: err}
	}
	settings = maps.Clone(settings)
	if settings == nil {
		settings = map[string]any{}
	}
	// Descriptions mirroring the body follow its projection. The account's
	// settings are copied so one post's caption never reaches another.
	destination := maps.Clone(version.Settings)
	if destination == nil {
		destination = map[string]any{}
	}
	description := textutil.FirstNonEmptyRaw(
		posttext.ProjectEquivalentText(row.Description, body, delivered),
		posttext.ProjectEquivalentText(rendition.Description, body, delivered),
	)
	projectDescriptions(body, delivered, settings, destination)
	field, caption, err := publicationsource.DeliveryCaption(settings, rendition.Platform, account.InstanceURL)
	if err != nil {
		return Post{}, &Error{Part: PartCaption, Err: err}
	}
	if field != "" {
		description = caption
		settings[field], destination[field] = caption, caption
	}
	delete(destination, posttext.NativeSettingsKey)
	delete(settings, posttext.NativeSettingsKey)
	switch {
	case version.connected():
		// The other service receives handles as text and refuses settings it
		// does not know, so the selections themselves stay here.
		for _, selected := range []map[string]any{destination, settings} {
			delete(selected, posttext.SettingsKey)
			delete(selected, publicationsource.CaptionMentionsKey)
		}
	case projection != nil:
		settings[posttext.NativeSettingsKey] = projection
	}
	merged, err := normalized(withOwn(destination, settings))
	if err != nil {
		return Post{}, err
	}
	return Post{
		Body:        delivered,
		Title:       capabilities.DestinationTitle(rendition.Platform, version.PostName, row.Title, rendition.Title),
		Description: description,
		Settings:    merged,
	}, nil
}

func (source Source) segment(id string) (models.PublicationSegment, map[string]any, bool) {
	for i, segment := range source.segments {
		if segment.ID == id {
			return segment, source.settings[i], true
		}
	}
	return models.PublicationSegment{}, nil, false
}

// poll applies the shared poll choice. A joined post settles every source's
// poll together; any other post settles its own source's poll.
func (source Source) poll(version Version, row models.RenditionSegment, settings map[string]any, joined bool) (string, map[string]any, error) {
	rendition, account := version.Rendition, version.Account
	if publicationsource.HasSourceOverrides(row.SourceOverridesJSON) || joined && source.hasPoll {
		body := publicationsource.JoinedSourceBody(source.segments, row.SourceOverridesJSON, row.BodyOverride)
		body, settings, err := publicationpoll.ResolveJoined(source.settings, account.ID, rendition.Platform, rendition.OutputProfile, body, settings)
		if err != nil {
			return "", nil, &Error{Part: PartJoinedPoll, Err: err}
		}
		return body, settings, nil
	}
	segment, shared, found := source.segment(row.PublicationSegmentID)
	if !found || shared[publicationpoll.SettingsKey] == nil {
		return row.Body, settings, nil
	}
	body := segment.Body
	if row.BodyOverride != nil {
		body = *row.BodyOverride
	}
	body, settings, err := publicationpoll.Resolve(shared, account.ID, rendition.Platform, rendition.OutputProfile, body, settings)
	if err != nil {
		return "", nil, &Error{Part: PartPoll, Err: err}
	}
	return body, settings, nil
}

// link keeps automatic cards in sync with outgoing URLs. Inheritance comes from
// the authored text, never from a generated poll block.
func (source Source) link(version Version, row models.RenditionSegment, settings map[string]any, joined bool, attached int) (map[string]any, error) {
	segment, shared, found := source.segment(row.PublicationSegmentID)
	if !found || shared[publicationlink.SettingsKey] == nil {
		return settings, nil
	}
	authored := publicationsource.AuthoredBody(segment, source.segments, row.SourceOverridesJSON, row.BodyOverride, joined)
	if publicationsource.HasTrackedLinks(source.segments) {
		var err error
		if authored, _, err = publicationsource.ResolveOutgoing(source.segments, row.PublicationSegmentID, row.SourceOverridesJSON, row.BodyOverride, settings, joined, version.Account.ID); err != nil {
			return nil, &Error{Part: PartText, Err: err}
		}
	}
	settings, err := publicationlink.ResolveEffective(shared, version.Account.ID, version.Rendition.Platform, authored, version.Settings, settings, attached)
	if err != nil {
		return nil, &Error{Part: PartLink, Err: err}
	}
	return settings, nil
}

func projectDescriptions(body, delivered string, targets ...map[string]any) {
	for _, values := range targets {
		for _, key := range []string{"description", "video_description"} {
			if value, ok := values[key].(string); ok {
				values[key] = posttext.ProjectEquivalentText(value, body, delivered)
			}
		}
	}
}

func withOwn(destination, own map[string]any) map[string]any {
	merged := make(map[string]any, len(destination)+len(own))
	maps.Copy(merged, destination)
	maps.Copy(merged, own)
	return merged
}

// normalized gives resolved settings the JSON value types networks read from
// stored settings, such as float64 numbers and plain maps.
func normalized(settings map[string]any) (map[string]any, error) {
	data, err := json.Marshal(settings)
	if err != nil {
		return nil, fmt.Errorf("encode settings: %w", err)
	}
	result := map[string]any{}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("decode settings: %w", err)
	}
	return result, nil
}
