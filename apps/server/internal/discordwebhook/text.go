package discordwebhook

import (
	"strings"
	"unicode"
)

const maxPlainText = 200

var markdown = strings.NewReplacer(
	"\\", "\\\\", "*", "\\*", "_", "\\_", "~", "\\~", "`", "\\`", "|", "\\|",
	"[", "\\[", "]", "\\]", "<", "\\<", ">", "\\>", "#", "\\#", "@", "@\u200b",
)

// PlainText shows a name someone typed as written, on one line, instead of as
// Discord formatting or a mention.
func PlainText(value string) string {
	return markdown.Replace(singleLine(value))
}

// CodeText keeps a value such as an email address exact and easy to copy. It
// returns nothing for an empty value, because Discord rejects empty fields.
func CodeText(value string) string {
	value = strings.ReplaceAll(singleLine(value), "`", "'")
	if value == "" {
		return ""
	}
	return "`" + value + "`"
}

func singleLine(value string) string {
	value = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, value))
	if runes := []rune(value); len(runes) > maxPlainText {
		return string(runes[:maxPlainText])
	}
	return value
}
