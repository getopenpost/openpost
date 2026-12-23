package publicationbuilder

import (
	"strings"
	"unicode/utf8"
)

const (
	ideaGap             = "\n\n[...]\n\n"
	maxIdeaClosingRunes = 2_000
)

// FitIdea shortens material nobody typed, such as release notes an automation
// passes on. It keeps the start and the closing paragraph, where a link or a
// signature usually is, and drops what lies between.
func FitIdea(text string) string {
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) <= maxIdeaCharacters {
		return text
	}
	closing := ""
	if index := strings.LastIndex(text, "\n\n"); index >= 0 && utf8.RuneCountInString(text[index+2:]) <= maxIdeaClosingRunes {
		closing = ideaGap + text[index+2:]
	}
	start := string([]rune(text)[:maxIdeaCharacters-utf8.RuneCountInString(closing)])
	if index := strings.LastIndex(start, "\n"); index > len(start)/2 {
		start = start[:index]
	}
	return strings.TrimSpace(start) + closing
}
