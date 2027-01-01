package bytebudget

import (
	"math"
	"net/url"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// ReplaceAll reserves the exact projected length before calling strings.ReplaceAll.
func ReplaceAll(b *Budget, s, old, repl string) (string, error) {
	// strings.Count(s, "") returns utf8.RuneCountInString(s) + 1.
	total, ok := projectedReplaceSize(int64(len(s)), int64(strings.Count(s, old)), int64(len(old)), int64(len(repl)))
	if !ok {
		return "", b.overflowError(0)
	}
	if err := b.Reserve(total); err != nil {
		return "", err
	}
	return strings.ReplaceAll(s, old, repl), nil
}

func projectedReplaceSize(baseLen, count, oldLen, replLen int64) (int64, bool) {
	if count == 0 {
		return baseLen, true
	}
	if replLen >= oldLen {
		growth, ok := CheckedMul(count, replLen-oldLen)
		return baseLen + growth, ok && growth <= int64(math.MaxInt)-baseLen
	}
	shrink, ok := CheckedMul(count, oldLen-replLen)
	return baseLen - shrink, ok && shrink <= baseLen
}

func Concat(b *Budget, parts ...string) (string, error) {
	var total int64
	for _, part := range parts {
		total += int64(len(part))
	}
	if err := b.Reserve(total); err != nil {
		return "", err
	}
	return strings.Join(parts, ""), nil
}

func ToLower(b *Budget, s string) (string, error) {
	return mapCase(b, s, unicode.ToLower, strings.ToLower)
}

func ToUpper(b *Budget, s string) (string, error) {
	return mapCase(b, s, unicode.ToUpper, strings.ToUpper)
}

func mapCase(b *Budget, s string, mapRune func(rune) rune, apply func(string) string) (string, error) {
	if b == nil {
		return "", b.overflowError(0)
	}
	remaining := b.Remaining()
	var projected int64
	for i := 0; i < len(s); {
		if s[i] < utf8.RuneSelf {
			projected++
			i++
		} else {
			r, width := utf8.DecodeRuneInString(s[i:])
			projected += int64(utf8.RuneLen(mapRune(r)))
			i += width
		}
		if projected > remaining {
			return "", b.Reserve(projected)
		}
	}
	if err := b.Reserve(projected); err != nil {
		return "", err
	}
	return apply(s), nil
}

func TruncateRunes(b *Budget, s string, limit int) (string, error) {
	if limit <= 0 || len(s) == 0 {
		return "", b.Reserve(0)
	}
	end := 0
	for count := 0; end < len(s) && count < limit; count++ {
		_, width := utf8.DecodeRuneInString(s[end:])
		end += width
	}
	if err := b.Reserve(int64(end)); err != nil {
		return "", err
	}
	return s[:end], nil
}

type templateSpan struct {
	start, end int
	repl       string
}

// ExpandTemplate replaces matches of pattern in tmpl with resolve, aborting
// before allocating output if the projected size exceeds b.
func ExpandTemplate(b *Budget, tmpl string, pattern *regexp.Regexp, resolve func(token string, submatches []string) (string, error)) (string, error) {
	if b == nil {
		return "", b.overflowError(0)
	}
	spans, projected, err := planTemplateSpans(b, tmpl, pattern, resolve)
	if err != nil {
		return "", err
	}
	if err := b.Reserve(projected); err != nil {
		return "", err
	}
	if len(spans) == 0 {
		return tmpl, nil
	}
	var out strings.Builder
	out.Grow(int(projected))
	cursor := 0
	for _, span := range spans {
		out.WriteString(tmpl[cursor:span.start])
		out.WriteString(span.repl)
		cursor = span.end
	}
	out.WriteString(tmpl[cursor:])
	return out.String(), nil
}

func planTemplateSpans(b *Budget, tmpl string, pattern *regexp.Regexp, resolve func(token string, submatches []string) (string, error)) ([]templateSpan, int64, error) {
	remaining := b.Remaining()
	var spans []templateSpan
	var projected int64
	for pos := 0; pos < len(tmpl); {
		loc := pattern.FindStringSubmatchIndex(tmpl[pos:])
		if loc == nil {
			return spans, projected + int64(len(tmpl)-pos), nil
		}
		start, end := pos+loc[0], pos+loc[1]
		projected += int64(start - pos)
		if projected > remaining {
			return nil, 0, b.Reserve(projected)
		}
		repl, err := resolve(tmpl[start:end], extractSubmatches(tmpl, pos, loc))
		if err != nil {
			return nil, 0, err
		}
		projected += int64(len(repl))
		if projected > remaining {
			return nil, 0, b.Reserve(projected)
		}
		spans = append(spans, templateSpan{start: start, end: end, repl: repl})
		if end > start {
			pos = end
		} else {
			_, width := utf8.DecodeRuneInString(tmpl[end:])
			pos = end + max(1, width)
		}
	}
	return spans, projected, nil
}

func extractSubmatches(tmpl string, base int, loc []int) []string {
	subs := make([]string, len(loc)/2-1)
	for i := 1; i < len(loc)/2; i++ {
		if s, e := loc[2*i], loc[2*i+1]; s >= 0 && e >= s {
			subs[i-1] = tmpl[base+s : base+e]
		}
	}
	return subs
}

// URLEncodeQuery reserves the exact percent-encoded size before encoding.
func URLEncodeQuery(b *Budget, values url.Values) (string, error) {
	var total int64
	pairs := 0
	for key, list := range values {
		keyLen := queryEscapedLen(key)
		for _, val := range list {
			if pairs > 0 {
				total++
			}
			total += keyLen + 1 + queryEscapedLen(val)
			pairs++
		}
	}
	if err := b.Reserve(total); err != nil {
		return "", err
	}
	return values.Encode(), nil
}

func queryEscapedLen(s string) int64 {
	var total int64
	for i := 0; i < len(s); i++ {
		c := s[i]
		if ('A' <= c && c <= 'Z') || ('a' <= c && c <= 'z') || ('0' <= c && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' || c == ' ' {
			total++
		} else {
			total += 3
		}
	}
	return total
}
