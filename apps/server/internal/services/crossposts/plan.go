package crossposts

import (
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/providerlimits"
)

// draftPart is one post of the original, ready for other networks.
type draftPart struct {
	text  copyText
	media []platform.AuthoredMedia
}

// verdict is what becomes of one post on one account.
type verdict struct {
	// skip says why the account can never take this post.
	skip string
	// hold says why a person should look at it first.
	hold     string
	posts    int
	settings map[string]any
}

// judge compares the post with what the account's network takes. The check
// before publishing looks at everything again with the stored files; this one
// decides the shape of the copy and gives the reasons people read most.
func judge(account models.SocialAccount, parts []draftPart, warning string, sensitive bool) verdict {
	network := networkOf(account)
	if missing := network.missing(parts); missing != "" {
		return verdict{skip: missing}
	}
	settings, hold := network.markings(parts, warning, sensitive)
	result := verdict{posts: len(parts), settings: settings, hold: hold}
	if result.hold != "" {
		return result
	}
	resolved := network.resolve(parts, settings)
	joined := len(parts) > 1 && resolved.SegmentStrategy == "join"
	if result.hold = network.tooManyFiles(parts, resolved.Media.MaxCount, joined); result.hold != "" {
		return result
	}
	limit := network.limit(resolved.Capability)
	if limit <= 0 {
		return result
	}
	if joined {
		if length := network.length(parts, settings); length > limit {
			result.hold = tooLong(network.name, limit, length, true)
		}
		return result
	}
	posts := 0
	for _, part := range parts {
		pieces, possible := split(part.text, func(text copyText) bool { return network.fits(text, limit, settings) })
		if !possible || (len(pieces) > 1 && !network.threads()) {
			result.hold = tooLong(network.name, limit, network.length([]draftPart{part}, settings), false)
			return result
		}
		posts += len(pieces)
	}
	result.posts = posts
	return result
}

// tooManyFiles says which post has more files than the network takes in one.
func (n network) tooManyFiles(parts []draftPart, most int, joined bool) string {
	if most <= 0 {
		return ""
	}
	fullest, total := 0, 0
	for _, part := range parts {
		fullest, total = max(fullest, len(part.media)), total+len(part.media)
	}
	if joined {
		fullest = total
	}
	if fullest <= most {
		return ""
	}
	return fmt.Sprintf("%s takes %d %s in one post. This %s has %d.", n.name, most, plural(most, "file", "files"), noun(joined), fullest)
}

// splitFor cuts the parts so every given account can take each piece. Files
// stay with the beginning of their part.
func splitFor(accounts []models.SocialAccount, settings map[string]map[string]any, parts []draftPart) ([]draftPart, bool) {
	type demand struct {
		network  network
		limit    int
		settings map[string]any
	}
	demands := make([]demand, len(accounts))
	for i, account := range accounts {
		network := networkOf(account)
		demands[i] = demand{network, network.limit(network.resolve(parts, settings[account.ID]).Capability), settings[account.ID]}
	}
	var result []draftPart
	for _, part := range parts {
		pieces, possible := split(part.text, func(text copyText) bool {
			return !slices.ContainsFunc(demands, func(d demand) bool { return d.limit > 0 && !d.network.fits(text, d.limit, d.settings) })
		})
		if !possible {
			return nil, false
		}
		for i, piece := range pieces {
			next := draftPart{text: piece}
			if i == 0 {
				next.media = part.media
			}
			result = append(result, next)
		}
	}
	return result, true
}

func tooLong(name string, limit, length int, thread bool) string {
	return fmt.Sprintf("%s allows %s characters. This %s has %s.", name, thousands(limit), noun(thread), thousands(length))
}

func noun(thread bool) string {
	if thread {
		return "thread"
	}
	return "post"
}

func plural(count int, one, many string) string {
	if count == 1 {
		return one
	}
	return many
}

func thousands(value int) string {
	digits := strconv.Itoa(value)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "," + digits[i:]
	}
	return digits
}

// network is what an account's provider takes, over the account's connection.
type network struct {
	account models.SocialAccount
	name    string
	catalog []capabilities.Capability
}

func networkOf(account models.SocialAccount) network {
	result := network{account: account, name: capabilities.ProviderDisplayName(account.Platform)}
	if account.PublishingConnectionID != "" {
		result.catalog = capabilities.ZernioCatalog(account.Platform)
		return result
	}
	for _, capability := range capabilities.All() {
		if capability.Provider == account.Platform {
			result.catalog = append(result.catalog, capability)
		}
	}
	return result
}

func takes(capability capabilities.Capability, kind string) bool {
	return capability.Media.MaxCount != 0 && (len(capability.Media.AllowedMIMEs) == 0 ||
		slices.ContainsFunc(capability.Media.AllowedMIMEs, func(mime string) bool { return strings.HasPrefix(mime, kind+"/") }))
}

// kinds reports what the files can be used as. A GIF passes for both.
func kinds(parts []draftPart) (images, videos bool) {
	for _, part := range parts {
		for _, media := range part.media {
			images = images || media.Kind == platform.AuthoredImage || media.Kind == platform.AuthoredGIF
			videos = videos || media.Kind != platform.AuthoredImage
		}
	}
	return images, videos
}

// missing says what every format of the network needs and the post lacks.
func (n network) missing(parts []draftPart) string {
	images, videos := kinds(parts)
	takesImages, takesVideos := false, false
	for _, capability := range n.catalog {
		if capability.Media.MinCount == 0 {
			return ""
		}
		takesImages = takesImages || takes(capability, "image")
		takesVideos = takesVideos || takes(capability, "video")
	}
	switch {
	case (images && takesImages) || (videos && takesVideos):
		return ""
	case takesImages && takesVideos:
		return n.name + " needs a picture or a video."
	case takesImages:
		return n.name + " needs a picture."
	case takesVideos:
		return n.name + " needs a video."
	}
	return "OpenPost cannot post to " + n.name + " with this account."
}

func (n network) resolve(parts []draftPart, settings map[string]any) capabilities.ResolvedCapability {
	input := capabilities.ResolveInput{Settings: settings, CreationPreset: "post"}
	if len(parts) > 1 {
		input.CreationPreset = "thread"
	}
	for i, part := range parts {
		segment := capabilities.ResolveSegment{ID: strconv.Itoa(i), Body: part.text.body}
		for j, media := range part.media {
			item := capabilities.MediaItem{ID: fmt.Sprintf("%d-%d", i, j), MimeType: "image/jpeg", Width: media.Width, Height: media.Height, DurationMS: media.Duration.Milliseconds()}
			if media.Kind != platform.AuthoredImage {
				item.MimeType = "video/mp4"
			}
			segment.Media = append(segment.Media, item)
		}
		input.Segments = append(input.Segments, segment)
	}
	if n.account.PublishingConnectionID != "" {
		return capabilities.ResolveZernio(n.account.Platform, input)
	}
	return capabilities.Resolve(n.account.Platform, input)
}

func (n network) threads() bool {
	two := []draftPart{{text: copyText{body: "1"}}, {text: copyText{body: "2"}}}
	resolved := n.resolve(two, nil)
	return resolved.Profile == models.ContentProfileThread && resolved.SegmentStrategy == "preserve"
}

func (n network) limit(capability capabilities.Capability) int {
	if n.account.Platform == capabilities.ProviderX &&
		!platform.XStoredCapabilityHasPremiumLimits(n.account.CapabilityState, n.account.CapabilityCheckedAt, time.Now().UTC()) {
		return providerlimits.XStandardTextLimit
	}
	return capability.TextLimit
}

func (n network) fits(text copyText, limit int, settings map[string]any) bool {
	return n.length([]draftPart{{text: text}}, settings) <= limit
}

// length counts what the network counts, after saved people got their name there.
func (n network) length(parts []draftPart, settings map[string]any) int {
	bodies := make([]string, 0, len(parts))
	for _, part := range parts {
		body := part.text.body
		if len(part.text.mentions) > 0 {
			projection := &posttext.Projection{Mentions: posttext.Mentions{Version: 1, Spans: part.text.mentions}}
			if projected, _, err := posttext.ForDestination(body, n.account.Platform, n.account.InstanceURL, projection); err == nil {
				body = projected
			}
		}
		if body != "" {
			bodies = append(bodies, body)
		}
	}
	_, length := capabilities.PostTextLength(n.account.Platform, strings.Join(bodies, "\n\n"), settings)
	return length
}

// markings puts the author's warning and sensitive mark into the network's own
// settings. A network without a place for them would show what the author hid.
func (n network) markings(parts []draftPart, warning string, sensitive bool) (map[string]any, string) {
	if warning == "" && !sensitive {
		return nil, ""
	}
	settings := map[string]any{}
	available := map[string]bool{}
	for _, setting := range n.resolve(parts, nil).Settings {
		available[setting.Key] = setting.UnavailableReason == ""
	}
	switch {
	case warning == "":
	case available["spoiler_text"]:
		settings["spoiler_text"] = warning
	case available["nsfw_summary"] && available["nsfw"]:
		settings["nsfw_summary"], settings["nsfw"] = warning, true
	default:
		return nil, n.name + " cannot show your content warning."
	}
	if !sensitive {
		return settings, ""
	}
	for _, key := range []string{"sensitive", "nsfw", "spoiler"} {
		if available[key] {
			settings[key] = true
			return settings, ""
		}
	}
	return nil, n.name + " cannot hide your media as sensitive."
}
