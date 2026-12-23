package textsearch

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// QuotedText is a stretch of quoted text. Match marks the words that were searched for.
type QuotedText struct {
	Text  string `json:"text"`
	Match bool   `json:"match,omitempty" doc:"These words answer the search"`
}

// Terms are the folded words a query asks for, without what it excludes.
type Terms struct {
	words [][]rune
	whole []rune
}

// Parse reads a query the way openpost_search_query does.
func Parse(query string) Terms {
	var terms Terms
	for index, quoted := range strings.Split(query, `"`) {
		excluded := index%2 == 1 && strings.HasSuffix(strings.TrimRight(strings.Split(query, `"`)[index-1], " "), "-")
		for _, field := range strings.Fields(quoted) {
			if excluded || (index%2 == 0 && (strings.HasPrefix(field, "-") || strings.EqualFold(field, "or"))) {
				continue
			}
			for _, word := range foldedWords(field) {
				word = withoutArticle(word)
				if !contains(terms.words, word) {
					terms.words = append(terms.words, word)
				}
				if len(terms.whole) > 0 && (!spaceless(word[0]) || !spaceless(terms.whole[len(terms.whole)-1])) {
					terms.whole = append(terms.whole, ' ')
				}
				terms.whole = append(terms.whole, word...)
			}
		}
	}
	return terms
}

// Empty reports a query with nothing to look for, such as "!!!".
func (terms Terms) Empty() bool { return len(terms.words) == 0 }

// Shortened is the query for words close to these: each long word gives up its
// ending, which finds "price" and "prices" for "pricing" and forgives a slip
// near the end. It is empty when no word is long enough to spare one.
func (terms Terms) Shortened() string {
	words, changed := make([]string, len(terms.words)), false
	for index, word := range terms.words {
		if len(word) >= 5 && !spaceless(word[0]) {
			word, changed = word[:max(4, len(word)-3)], true
		}
		words[index] = string(word)
	}
	if !changed {
		return ""
	}
	return strings.Join(words, " ")
}

// withoutArticle drops the Arabic "the", and an "and" before it, as the index does.
func withoutArticle(word []rune) []rune {
	for _, article := range []string{"وال", "ال"} {
		if rest, found := strings.CutPrefix(string(word), article); found && utf8.RuneCountInString(rest) >= 2 {
			return []rune(rest)
		}
	}
	return word
}

func contains(words [][]rune, word []rune) bool {
	for _, other := range words {
		if string(other) == string(word) {
			return true
		}
	}
	return false
}

func foldedWords(text string) [][]rune {
	folded := fold(text)
	var words [][]rune
	for start := 0; start < len(folded.runes); start++ {
		if !folded.starts(start) {
			continue
		}
		end := start
		for end < len(folded.runes) && folded.runes[end] != ' ' && spaceless(folded.runes[end]) == spaceless(folded.runes[start]) {
			end++
		}
		words = append(words, folded.runes[start:end])
		start = end - 1
	}
	return words
}

// foldedText is text as the index sees it, with the byte each rune came from.
type foldedText struct {
	runes []rune
	from  []int
	size  int
}

func fold(text string) foldedText {
	out := foldedText{runes: make([]rune, 0, len(text)), from: make([]int, 0, len(text)), size: len(text)}
	add := func(char rune, at int) {
		out.runes = append(out.runes, char)
		out.from = append(out.from, at)
	}
	for at, char := range text {
		if char < utf8.RuneSelf {
			if unicode.IsLetter(char) || unicode.IsDigit(char) {
				add(unicode.ToLower(char), at)
			} else {
				add(' ', at)
			}
			continue
		}
		for _, part := range norm.NFKD.String(string(char)) {
			switch replacement, special := specialLetters[part]; {
			case special:
				for _, letter := range replacement {
					add(letter, at)
				}
			case part == '\u3099' || part == '\u309a': // Kana sound marks are letters, not accents.
				if last := len(out.runes) - 1; last >= 0 {
					composed := norm.NFC.String(string([]rune{out.runes[last], part}))
					out.runes[last], _ = utf8.DecodeRuneInString(composed)
				}
			case unicode.Is(unicode.Mn, part) || part == 'ـ':
			case unicode.IsLetter(part) || unicode.IsDigit(part):
				add(unicode.ToLower(part), at)
			default:
				add(' ', at)
			}
		}
	}
	return out.composeHangul()
}

// composeHangul undoes NFKD for Korean, whose syllables it splits.
func (text foldedText) composeHangul() foldedText {
	write := 0
	for read := 0; read < len(text.runes); read++ {
		char := text.runes[read]
		if write > 0 && char >= 0x1161 && char <= 0x11c2 {
			composed := []rune(norm.NFC.String(string([]rune{text.runes[write-1], char})))
			if len(composed) == 1 {
				text.runes[write-1] = composed[0]
				continue
			}
		}
		text.runes[write], text.from[write] = char, text.from[read]
		write++
	}
	text.runes, text.from = text.runes[:write], text.from[:write]
	return text
}

// Letters that have no decomposition but that people type without their mark.
var specialLetters = map[rune]string{
	'ß': "ss", 'ẞ': "ss", 'ł': "l", 'Ł': "l", 'ø': "o", 'Ø': "o", 'đ': "d", 'Đ': "d", 'ı': "i",
	'æ': "ae", 'Æ': "ae", 'œ': "oe", 'Œ': "oe", 'þ': "th", 'Þ': "th", 'ð': "d", 'Ð': "d",
	'ى': "ي", 'ة': "ه", 'ٱ': "ا",
}

// spaceless marks the scripts whose words may start anywhere in a line.
func spaceless(char rune) bool {
	return unicode.In(char, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) || char == 'ー' || char == '々'
}

// starts reports whether a word can begin at a rune.
func (text foldedText) starts(at int) bool {
	char := text.runes[at]
	if char == ' ' {
		return false
	}
	if at == 0 || text.runes[at-1] == ' ' || spaceless(char) || spaceless(text.runes[at-1]) {
		return true
	}
	// Arabic joins "the" and "and" to the word after them.
	if at >= 2 && text.runes[at-1] == 'ل' && text.runes[at-2] == 'ا' {
		return at == 2 || text.runes[at-3] == ' ' || (text.runes[at-3] == 'و' && (at == 3 || text.runes[at-4] == ' '))
	}
	return false
}

func (text foldedText) has(at int, word []rune) bool {
	if at+len(word) > len(text.runes) {
		return false
	}
	for offset, char := range word {
		if text.runes[at+offset] != char {
			return false
		}
	}
	return true
}

type found struct {
	start, end int
	word       int
	whole      bool
}

// Found is where a text answers a query, and how well.
type Found struct {
	// Score is 0 when a word is missing. A whole phrase beats whole words, which
	// beat beginnings of words.
	Score float64
	text  string
	at    foldedText
	hits  []found
}

// Find looks for the terms in one text.
func (terms Terms) Find(text string) Found {
	result := Found{text: text, at: fold(text)}
	phrase := false
	for at := range result.at.runes {
		if !result.at.starts(at) {
			continue
		}
		phrase = phrase || (len(terms.words) > 1 && result.at.has(at, terms.whole))
		best := terms.longestAt(result.at, at)
		if best < 0 {
			continue
		}
		end := at + len(terms.words[best])
		complete := end == len(result.at.runes) || result.at.runes[end] == ' ' || spaceless(result.at.runes[at])
		result.hits = append(result.hits, found{start: at, end: end, word: best, whole: complete})
	}
	result.Score = terms.score(result, phrase)
	return result
}

// longestAt is the index of the longest word that stands at a position, or -1.
func (terms Terms) longestAt(text foldedText, at int) int {
	best := -1
	for index, word := range terms.words {
		if text.has(at, word) && (best < 0 || len(word) > len(terms.words[best])) {
			best = index
		}
	}
	return best
}

func (terms Terms) score(result Found, phrase bool) float64 {
	if len(terms.words) == 0 {
		return 0
	}
	words := make([]float64, len(terms.words))
	for _, hit := range result.hits {
		if hit.whole {
			words[hit.word] = 1
		} else {
			words[hit.word] = max(words[hit.word], 0.6)
		}
	}
	score := 0.0
	for _, word := range words {
		if word == 0 {
			return 0
		}
		score += word
	}
	score /= float64(len(words))
	if phrase || len(words) == 1 {
		score += 0.5
	}
	// A match that opens the text, or fills it, says more than one deep inside.
	if result.hits[0].start < 60 {
		score += 0.2
	}
	if len(result.at.runes) <= len(terms.whole)+2 {
		score += 0.5
	}
	return score
}

// FindInside is Find for names and filenames, where the letters may also stand
// in the middle of a word. Such a match scores below every other.
func (terms Terms) FindInside(text string) Found {
	result := terms.Find(text)
	if len(result.hits) > 0 || len(terms.whole) < 3 {
		return result
	}
	for at := range result.at.runes {
		if result.at.has(at, terms.whole) {
			result.Score = 0.2
			result.hits = []found{{start: at, end: at + len(terms.whole)}}
			break
		}
	}
	return result
}

// Hits counts the places that hold a searched word, even when others are missing.
func (result Found) Hits() int { return len(result.hits) }

// excerptBefore and excerptRunes keep a quote to about two lines, with the
// match near its start.
const (
	excerptBefore = 40
	excerptRunes  = 180
)

// Excerpt quotes the words around the first good match on one line. Without a
// match it quotes the beginning.
func (result Found) Excerpt() []QuotedText {
	start, end := 0, len(result.text)
	if utf8.RuneCountInString(result.text) > excerptRunes {
		if anchor := result.anchor(); anchor > 0 {
			start = result.backTo(result.byteAt(anchor))
		}
		end = start
		for count := 0; end < len(result.text) && count < excerptRunes; count++ {
			_, size := utf8.DecodeRuneInString(result.text[end:])
			end += size
		}
		if end < len(result.text) {
			if space := strings.LastIndexAny(result.text[start:end], " \n"); space > (end-start)*3/4 {
				end = start + space
			}
		}
	}
	spans := []QuotedText{}
	push := func(text string, match bool) {
		if text = strings.Join(splitKeepingEdges(text), " "); text != "" {
			spans = append(spans, QuotedText{Text: text, Match: match})
		}
	}
	at := start
	if start > 0 {
		push("…", false)
		at = len(result.text) - len(strings.TrimLeft(result.text[start:], " \n"))
	}
	for _, hit := range result.hits {
		from, to := result.byteAt(hit.start), result.byteAt(hit.end)
		if from < at || to > end {
			continue
		}
		push(result.text[at:from], false)
		push(result.text[from:to], true)
		at = to
	}
	push(strings.TrimRight(result.text[at:end], " \n"), false)
	if end < len(result.text) {
		push("…", false)
	}
	return joinPlain(spans)
}

// anchor is the hit the quote is built around: a whole word before a beginning.
func (result Found) anchor() int {
	for _, hit := range result.hits {
		if hit.whole {
			return hit.start
		}
	}
	if len(result.hits) > 0 {
		return result.hits[0].start
	}
	return 0
}

func (result Found) byteAt(rune int) int {
	if rune >= len(result.at.from) {
		return result.at.size
	}
	return result.at.from[rune]
}

// backTo moves a quote's start back to the beginning of a nearby word.
func (result Found) backTo(at int) int {
	start := at
	for count := 0; start > 0 && count < excerptBefore; count++ {
		_, size := utf8.DecodeLastRuneInString(result.text[:start])
		start -= size
	}
	if start == 0 {
		return 0
	}
	if space := strings.IndexAny(result.text[start:at], " \n"); space >= 0 {
		return start + space + 1
	}
	return start
}

// splitKeepingEdges splits on white space and keeps one space at either edge.
func splitKeepingEdges(text string) []string {
	fields := strings.Fields(text)
	if text == "" {
		return nil
	}
	if len(fields) == 0 {
		return []string{"", ""}
	}
	if first, _ := utf8.DecodeRuneInString(text); unicode.IsSpace(first) {
		fields[0] = " " + fields[0]
	}
	if last, _ := utf8.DecodeLastRuneInString(text); unicode.IsSpace(last) {
		fields[len(fields)-1] += " "
	}
	return fields
}

func joinPlain(spans []QuotedText) []QuotedText {
	joined := spans[:0]
	for _, span := range spans {
		if last := len(joined) - 1; last >= 0 && joined[last].Match == span.Match {
			joined[last].Text += span.Text
			continue
		}
		joined = append(joined, span)
	}
	return joined
}
