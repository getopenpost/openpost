package crossposts

import (
	"cmp"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/rivo/uniseg"
)

const noCopyTag = "nocopy"

var (
	hashtag = regexp.MustCompile(`#[\p{L}\p{M}\p{N}_]+`)
	// An address ends at a space or at the punctuation of scripts without spaces.
	address = regexp.MustCompile(`(?i)https?://[^\s、。，！？；：「」『』（）【】《》]+`)
	// A handle written in the text, with or without its server.
	handle = regexp.MustCompile(`@[\p{L}\p{N}_][\p{L}\p{N}_.-]*(?:@[\p{L}\p{N}.-]+)?`)
)

// copyText is the text of one post on its way to other networks.
type copyText struct {
	body string
	// mentions are people the workspace has saved for several networks.
	mentions []posttext.MentionSpan
	// whole are byte ranges a split may not cut: links and people's names.
	whole [][2]int
}

// inAddress reports whether a place in the text belongs to a link.
func inAddress(links [][]int, at int) bool {
	return slices.ContainsFunc(links, func(link []int) bool { return at >= link[0] && at < link[1] })
}

// tagRanges finds a hashtag written on its own, in any letter case. The last
// part of an address can look like one.
func tagRanges(text, tag string) [][2]int {
	var found [][2]int
	links := address.FindAllStringIndex(text, -1)
	for _, match := range hashtag.FindAllStringIndex(text, -1) {
		before, _ := utf8.DecodeLastRuneInString(text[:match[0]])
		if strings.EqualFold(text[match[0]+1:match[1]], tag) && (match[0] == 0 || !tagRune(before)) && !inAddress(links, match[0]) {
			found = append(found, [2]int{match[0], match[1]})
		}
	}
	return found
}

func hasTag(text, tag string) bool { return len(tagRanges(text, tag)) > 0 }

func hasPhrase(text, phrase string) bool {
	return phrase != "" && strings.Contains(strings.ToLower(text), strings.ToLower(phrase))
}

// savedMention finds the workspace's own entry for a person.
type savedMention func(platform.AuthoredMention) (posttext.MentionTarget, bool)

type textEdit struct {
	start, end int
	text       string
	target     *posttext.MentionTarget
	person     bool
}

// prepareText turns an original into text for other networks. The words stay
// as written. Only the rule's own tag goes, and people are named without an
// "@", which on another network could be somebody else.
func prepareText(post platform.AuthoredPost, onlyTag string, saved savedMention) copyText {
	edits := append(reportedPeople(post, saved), writtenPeople(post.Text)...)
	if onlyTag != "" {
		for _, tag := range tagRanges(post.Text, onlyTag) {
			start, end := tidyRemoval(post.Text, tag[0], tag[1])
			edits = append(edits, textEdit{start: start, end: end})
		}
	}
	// A reported mention comes before the same handle found in the text.
	slices.SortStableFunc(edits, func(a, b textEdit) int { return cmp.Compare(a.start, b.start) })

	result := edited(post.Text, edits)
	if post.LinkURL != "" && !strings.Contains(result.body, post.LinkURL) {
		// The link of a preview card belongs to the post, so it is written out.
		if strings.TrimSpace(result.body) != "" {
			result.body = strings.TrimRightFunc(result.body, unicode.IsSpace) + "\n\n"
		}
		result.body += post.LinkURL
	}
	for _, link := range address.FindAllStringIndex(result.body, -1) {
		result.whole = append(result.whole, [2]int{link[0], link[1]})
	}
	return result.cut(0, len(result.body))
}

// reportedPeople names the people the network says the post mentions. Offsets
// that do not meet the text are left out.
func reportedPeople(post platform.AuthoredPost, saved savedMention) []textEdit {
	var edits []textEdit
	for _, mention := range post.Mentions {
		if mention.Start < 0 || mention.End > len(post.Text) || mention.Start >= mention.End ||
			!utf8.RuneStart(post.Text[mention.Start]) || (mention.End < len(post.Text) && !utf8.RuneStart(post.Text[mention.End])) {
			continue
		}
		edit := textEdit{start: mention.Start, end: mention.End, text: plainName(mention, post.Text[mention.Start:mention.End]), person: true}
		if target, found := saved(mention); found {
			edit.target = &target
		}
		edits = append(edits, edit)
	}
	return edits
}

// writtenPeople finds handles in the text itself, outside links and addresses.
func writtenPeople(text string) []textEdit {
	var edits []textEdit
	links := address.FindAllStringIndex(text, -1)
	for _, match := range handle.FindAllStringIndex(text, -1) {
		before, _ := utf8.DecodeLastRuneInString(text[:match[0]])
		if inAddress(links, match[0]) || (match[0] > 0 && (tagRune(before) || before == '/' || before == '.')) {
			continue
		}
		written := strings.TrimRight(text[match[0]:match[1]], ".-")
		edits = append(edits, textEdit{start: match[0], end: match[0] + len(written), text: handleName(written), person: true})
	}
	return edits
}

// edited applies edits sorted by their start. Of two that overlap the first
// one wins, and a removal still takes what is left of its range.
func edited(text string, edits []textEdit) copyText {
	var body strings.Builder
	result, last := copyText{}, 0
	for _, edit := range edits {
		if edit.start < last {
			if edit.text != "" || edit.end <= last {
				continue
			}
			edit.start = last
		}
		body.WriteString(text[last:edit.start])
		start := body.Len()
		body.WriteString(edit.text)
		if edit.person && edit.text != "" {
			result.whole = append(result.whole, [2]int{start, body.Len()})
		}
		if edit.target != nil && edit.text != "" {
			result.mentions = append(result.mentions, posttext.MentionSpan{Start: start, End: body.Len(), Text: edit.text, Target: *edit.target})
		}
		last = edit.end
	}
	body.WriteString(text[last:])
	result.body = body.String()
	return result
}

func plainName(mention platform.AuthoredMention, written string) string {
	if name := strings.Join(strings.Fields(strings.ReplaceAll(mention.DisplayName, "@", "")), " "); name != "" {
		return name
	}
	if mention.Handle != "" {
		return handleName(mention.Handle)
	}
	return handleName(written)
}

// handleName leaves out the "@" and the server of a handle such as @ana@example.social.
func handleName(written string) string {
	name, _, _ := strings.Cut(strings.TrimLeft(written, "@"), "@")
	return name
}

// tidyRemoval widens the range of a removed tag by the space or the line it
// leaves empty.
func tidyRemoval(text string, start, end int) (int, int) {
	blank := func(b byte) bool { return b == ' ' || b == '\t' }
	for start > 0 && blank(text[start-1]) {
		start--
	}
	if start > 0 && text[start-1] != '\n' {
		return start, end
	}
	for end < len(text) && blank(text[end]) {
		end++
	}
	switch {
	case end < len(text) && text[end] != '\n':
	case end < len(text):
		end++
		if strings.HasSuffix(text[:start], "\n\n") && end < len(text) && text[end] == '\n' {
			end++
		}
	case start > 0:
		start--
	}
	return start, end
}

// cut returns the text between two offsets without surrounding space.
func (t copyText) cut(start, end int) copyText {
	for start < end {
		r, size := utf8.DecodeRuneInString(t.body[start:end])
		if !unicode.IsSpace(r) {
			break
		}
		start += size
	}
	end = start + len(strings.TrimRightFunc(t.body[start:end], unicode.IsSpace))
	result := copyText{body: t.body[start:end]}
	for _, span := range t.mentions {
		if span.Start >= start && span.End <= end {
			span.Start, span.End = span.Start-start, span.End-start
			result.mentions = append(result.mentions, span)
		}
	}
	for _, whole := range t.whole {
		if whole[0] >= start && whole[1] <= end {
			result.whole = append(result.whole, [2]int{whole[0] - start, whole[1] - start})
		}
	}
	return result
}

// Places where a text may be cut, from the least to the most natural one.
const (
	cutWord = iota + 1
	cutSentence
	cutParagraph
)

// cuts lists every place a text may be cut for one of at least this level.
func (t copyText) cuts(level int) []int {
	var found []int
	rest, state, offset := t.body, -1, 0
	for rest != "" {
		var segment string
		segment, rest, _, state = uniseg.FirstLineSegmentInString(rest, state)
		offset += len(segment)
		if rest == "" || slices.ContainsFunc(t.whole, func(whole [2]int) bool { return offset > whole[0] && offset < whole[1] }) {
			continue
		}
		words := strings.TrimRightFunc(segment, unicode.IsSpace)
		spaced := len(words) < len(segment)
		last, _ := utf8.DecodeLastRuneInString(strings.TrimRight(words, `"'”’»)]`))
		next, _ := utf8.DecodeRuneInString(rest)
		kind := 0
		switch {
		case strings.Contains(segment[len(words):], "\n"):
			kind = cutParagraph
		case spaced && strings.ContainsRune(".!?…", last), strings.ContainsRune("。！？", last):
			kind = cutSentence
		case spaced, withoutSpaces(last) || withoutSpaces(next):
			kind = cutWord
		}
		if kind >= level {
			found = append(found, offset)
		}
	}
	return found
}

// withoutSpaces reports scripts that do not put spaces between words.
func withoutSpaces(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana)
}

// split cuts a text into parts that all fit: between paragraphs, else between
// sentences, else between words. It reports false when a single word, link or
// name is already too long.
func split(text copyText, fits func(copyText) bool) ([]copyText, bool) {
	var parts []copyText
	rest := text.cut(0, len(text.body))
	for !fits(rest) {
		longest := func(level int) int {
			cuts := rest.cuts(level)
			index, _ := slices.BinarySearchFunc(cuts, true, func(cut int, _ bool) int {
				if fits(rest.cut(0, cut)) {
					return -1
				}
				return 1
			})
			for index--; index >= 0; index-- {
				if part := rest.cut(0, cuts[index]); part.body != "" && fits(part) {
					return cuts[index]
				}
			}
			return 0
		}
		word := longest(cutWord)
		if word == 0 {
			return nil, false
		}
		at := word
		for _, level := range []int{cutParagraph, cutSentence} {
			// A natural place far too early would leave a stub of a post.
			if cut := longest(level); cut*3 >= word {
				at = cut
				break
			}
		}
		parts = append(parts, rest.cut(0, at))
		rest = rest.cut(at, len(rest.body))
	}
	return append(parts, rest), true
}
