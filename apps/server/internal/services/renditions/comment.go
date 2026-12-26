package renditions

import (
	"maps"
	"slices"
	"strings"

	"github.com/openpost/backend/internal/platform"
)

// A first comment is a setting of the post it goes under. It is never an
// output of its own, because every output is a post.

// foldComments accepts the older way of asking for a first comment, one more
// output that repeats the source of an earlier one, and makes it a setting.
func foldComments(provider string, outputs []OutputInput) []OutputInput {
	if !platform.SupportsFirstComment(provider) {
		return outputs
	}
	for len(outputs) > 1 {
		last := len(outputs) - 1
		comment := outputs[last]
		post := slices.IndexFunc(outputs, func(output OutputInput) bool {
			return output.PublicationSegmentID == comment.PublicationSegmentID
		})
		if post == last || comment.PublicationSegmentID == "" || !isComment(comment) {
			return outputs
		}
		message := comment.Body
		if comment.BodyOverride != nil {
			message = *comment.BodyOverride
		}
		outputs = slices.Clone(outputs[:last])
		if message = strings.TrimSpace(message); message != "" {
			outputs[post].Settings = withComment(outputs[post].Settings, message)
		}
	}
	return outputs
}

// isComment tells a comment from a post that repeats a source with files or
// decisions of its own.
func isComment(output OutputInput) bool {
	return len(output.Media) == 0 && len(output.SourceOverrides) == 0 && (output.MediaInherited == nil || !*output.MediaInherited)
}

func withComment(settings map[string]any, message string) map[string]any {
	next := maps.Clone(settings)
	if next == nil {
		next = map[string]any{}
	}
	next[platform.FirstCommentSettingKey] = message
	return next
}

// splitComment separates the comment from the settings of its post.
func splitComment(settings map[string]any) (string, map[string]any) {
	message, _ := settings[platform.FirstCommentSettingKey].(string)
	rest := maps.Clone(settings)
	delete(rest, platform.FirstCommentSettingKey)
	return strings.TrimSpace(message), rest
}

// joinComments gives the one joined post the first comment that anyone wrote
// for its parts.
func joinComments(outputs []OutputInput) map[string]any {
	settings := outputs[0].Settings
	for _, output := range outputs {
		if message, _ := splitComment(output.Settings); message != "" {
			return withComment(settings, message)
		}
	}
	return settings
}
