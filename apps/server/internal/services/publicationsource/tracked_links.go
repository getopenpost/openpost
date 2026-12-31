package publicationsource

import (
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/posttext"
)

// TrackedLinksKey holds authored tracking choices on a canonical segment.
const TrackedLinksKey = "tracked_links"

const maxTrackedLinksBytes = 512 * 1024

var (
	ErrTrackedLinks    = errors.New("invalid tracked link assignments")
	ErrTrackedLinkText = errors.New("a tracked link no longer matches this account's text; track the link again or use the original URL")
)

// TrackedLink replaces one URL in the text one account publishes. Start and
// End are UTF-8 byte offsets in that account's source body before any
// replacement. The authored body always keeps URL.
type TrackedLink struct {
	AccountID string `json:"account_id"`
	LinkID    string `json:"link_id"`
	URL       string `json:"url"`
	ShortURL  string `json:"short_url"`
	Start     int    `json:"start"`
	End       int    `json:"end"`
}

// ReadTrackedLinks decodes assignments and checks every rule that does not
// depend on the text or the database.
func ReadTrackedLinks(settings map[string]any) ([]TrackedLink, error) {
	raw := settings[TrackedLinksKey]
	if raw == nil {
		return nil, nil
	}
	data, err := json.Marshal(raw)
	if err != nil || len(data) > maxTrackedLinksBytes {
		return nil, ErrTrackedLinks
	}
	var links []TrackedLink
	if json.Unmarshal(data, &links) != nil {
		return nil, ErrTrackedLinks
	}
	slices.SortStableFunc(links, func(left, right TrackedLink) int {
		if order := strings.Compare(left.AccountID, right.AccountID); order != 0 {
			return order
		}
		return left.Start - right.Start
	})
	for i, link := range links {
		if !link.valid() {
			return nil, ErrTrackedLinks
		}
		if i > 0 && links[i-1].AccountID == link.AccountID && link.Start < links[i-1].End {
			return nil, ErrTrackedLinks
		}
	}
	return links, nil
}

func (link TrackedLink) valid() bool {
	return link.AccountID != "" && link.LinkID != "" && link.ShortURL != "" && link.Start >= 0 && link.End > link.Start && link.End-link.Start == len(link.URL) && completeURL(link.URL, link.URL)
}

// HasTrackedLinks lets the common untracked post skip a second resolution.
func HasTrackedLinks(canonical []models.PublicationSegment) bool {
	return slices.ContainsFunc(canonical, func(source models.PublicationSegment) bool {
		return strings.Contains(source.SettingsJSON, `"`+TrackedLinksKey+`"`)
	})
}

// AllTrackedLinks returns every account's assignments on a canonical segment.
func AllTrackedLinks(source models.PublicationSegment) ([]TrackedLink, error) {
	var settings map[string]any
	_ = json.Unmarshal([]byte(source.SettingsJSON), &settings)
	return ReadTrackedLinks(settings)
}

// SourceTrackedLinks returns one account's assignments on a canonical segment
// in text order.
func SourceTrackedLinks(source models.PublicationSegment, accountID string) ([]TrackedLink, error) {
	if accountID == "" {
		return nil, nil
	}
	links, err := AllTrackedLinks(source)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(links, func(link TrackedLink) bool { return link.AccountID != accountID }), nil
}

// projectTrackedLinks swaps each assigned URL once and moves mentions along.
func projectTrackedLinks(value posttext.Value, links []TrackedLink) (posttext.Value, error) {
	if len(links) == 0 {
		return value, nil
	}
	var spans []posttext.MentionSpan
	if value.Mentions != nil {
		spans = slices.Clone(value.Mentions.Spans)
	}
	var body strings.Builder
	position := 0
	for _, link := range links {
		if link.Start < position || link.End > len(value.Body) || !completeURLAt(value.Body, link.Start, link.URL) {
			return posttext.Value{}, ErrTrackedLinkText
		}
		for i := range spans {
			authored := value.Mentions.Spans[i]
			if authored.Start < link.End && link.Start < authored.End {
				return posttext.Value{}, ErrTrackedLinkText
			}
			if authored.Start >= link.End {
				spans[i].Start += len(link.ShortURL) - len(link.URL)
				spans[i].End += len(link.ShortURL) - len(link.URL)
			}
		}
		body.WriteString(value.Body[position:link.Start])
		body.WriteString(link.ShortURL)
		position = link.End
	}
	body.WriteString(value.Body[position:])
	output := posttext.Value{Body: body.String()}
	if value.Mentions != nil {
		output.Mentions = &posttext.Mentions{Version: value.Mentions.Version, Spans: spans}
	}
	return output, nil
}

// trailingPunctuation ends a sentence rather than an address: ASCII, Arabic
// (، ؛ ؟ ۔) and CJK full-width marks, as in the web and mobile composers.
const trailingPunctuation = ".,;:!?]}،؛؟۔。、，．！？；："

func isURLStopRune(r rune) bool {
	return unicode.IsSpace(r) || r == '\ufeff' || strings.ContainsRune(`<>"'`, r)
}

// completeURL reports whether text starts with exactly this web address, using
// the composer's rule for where an address ends. An assignment can never
// replace part of a longer address.
func completeURL(text, address string) bool {
	end := strings.IndexFunc(text, isURLStopRune)
	if end < 0 {
		end = len(text)
	}
	found := text[:end]
	for found != "" {
		last, size := utf8.DecodeLastRuneInString(found)
		if !strings.ContainsRune(trailingPunctuation, last) && (last != ')' || strings.Count(found, ")") <= strings.Count(found, "(")) {
			break
		}
		found = found[:len(found)-size]
	}
	if address == "" || found != address {
		return false
	}
	parsed, err := url.Parse(address)
	return err == nil && parsed.Host != "" && (parsed.Scheme == "https" || parsed.Scheme == "http")
}

func httpSchemePrefixLen(text string) int {
	switch {
	case len(text) >= 8 && strings.EqualFold(text[:8], "https://"):
		return 8
	case len(text) >= 7 && strings.EqualFold(text[:7], "http://"):
		return 7
	default:
		return 0
	}
}

// nextURLToken finds the next left-to-right http(s):// token in text starting
// at or after from, matching the web and mobile composer regex
// (/https?:\/\/[^\s<>"']+/giu).
func nextURLToken(text string, from int) (start, end int, ok bool) {
	for i := from; i < len(text); {
		if schemeLen := httpSchemePrefixLen(text[i:]); schemeLen > 0 {
			relEnd := strings.IndexFunc(text[i:], isURLStopRune)
			if relEnd < 0 {
				relEnd = len(text) - i
			}
			if relEnd > schemeLen {
				return i, i + relEnd, true
			}
			i += schemeLen
			continue
		}
		_, size := utf8.DecodeRuneInString(text[i:])
		i += size
	}
	return 0, 0, false
}

// completeURLAt reports whether byte offset start is the beginning of a
// left-to-right composer URL token equal to address. This matches web and
// mobile URL detection (allowing prefixes such as "Link:https://...",
// "👉https://...", and CJK text) while rejecting nested addresses inside an
// earlier URL (such as "https://b.test/https://a.test").
func completeURLAt(text string, start int, address string) bool {
	if start < 0 || start >= len(text) || !utf8.RuneStart(text[start]) {
		return false
	}
	for cursor := 0; cursor <= start; {
		matchStart, matchEnd, ok := nextURLToken(text, cursor)
		if !ok || matchStart > start {
			return false
		}
		if matchStart == start {
			return completeURL(text[matchStart:matchEnd], address)
		}
		if matchEnd > start {
			// start falls inside an earlier URL token (e.g. path or query value).
			return false
		}
		cursor = matchEnd
	}
	return false
}

func unchangedTrackedText(before, after string) (int, int) {
	prefix := 0
	for prefix < min(len(before), len(after)) && before[prefix] == after[prefix] {
		prefix++
	}
	for prefix > 0 && !utf8BoundaryInBoth(before, after, prefix, prefix) {
		prefix--
	}
	suffix := 0
	for suffix < min(len(before), len(after))-prefix && before[len(before)-1-suffix] == after[len(after)-1-suffix] {
		suffix++
	}
	for suffix > 0 && !utf8BoundaryInBoth(before, after, len(before)-suffix, len(after)-suffix) {
		suffix--
	}
	return prefix, suffix
}

func utf8BoundaryInBoth(before, after string, left, right int) bool {
	return (left == len(before) || utf8.RuneStart(before[left])) && (right == len(after) || utf8.RuneStart(after[right]))
}

// RemapTrackedLinks follows assignments through a plain-text edit of the shared
// body. An address the edit touched is dropped, so the original URL is used.
// Accounts with their own text keep their offsets.
func RemapTrackedLinks(before, after string, settings map[string]any, ownText func(accountID string) bool) error {
	links, err := ReadTrackedLinks(settings)
	if err != nil || len(links) == 0 || before == after {
		return err
	}
	prefix, suffix := unchangedTrackedText(before, after)
	next := make([]TrackedLink, 0, len(links))
	for _, link := range links {
		if !ownText(link.AccountID) {
			switch {
			case link.End <= prefix:
			case link.Start >= len(before)-suffix:
				link.Start += len(after) - len(before)
				link.End += len(after) - len(before)
			default:
				continue
			}
			if link.Start < 0 || link.End > len(after) || !completeURLAt(after, link.Start, link.URL) {
				continue
			}
		}
		next = append(next, link)
	}
	if len(next) == 0 {
		delete(settings, TrackedLinksKey)
		return nil
	}
	settings[TrackedLinksKey] = next
	return nil
}

// TrackedSources names the canonical segments whose text an output carries.
func TrackedSources(canonical []models.PublicationSegment, output models.RenditionSegment, outputCount int) []models.PublicationSegment {
	if outputCount == 1 && len(canonical) > 1 || HasSourceOverrides(output.SourceOverridesJSON) {
		return canonical
	}
	for _, source := range canonical {
		if source.ID == output.PublicationSegmentID {
			return []models.PublicationSegment{source}
		}
	}
	return nil
}
