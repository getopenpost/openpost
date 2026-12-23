package postgeneration

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/providerlimits"
)

var (
	rewriteLink    = regexp.MustCompile(`(?i)https?://[^\s<>"]+`)
	rewriteHandle  = regexp.MustCompile(`(?:^|[^\pL\pN_@#/.])([@#][\pL\pN_][\pL\pM\pN_.\-]*(?:@[\pL\pN.\-]+)?)`)
	rewriteNumber  = regexp.MustCompile(`\p{Nd}+(?:[.,:]\p{Nd}+)*`)
	sentenceEnding = ".,;:!?)]}'\"…。，！？"
)

// rewritePassage holds what every version of one selection is checked against.
type rewritePassage struct {
	intent        RewriteIntent
	before, after string
	// lead and tail are the blank edges of the selection, which stay as they are.
	lead, tail string
	text       string
	allowed    string
	keep       []string
	numbers    []string
	limits     []TextLimit
	dashes     bool
}

func (input RewriteInput) valid() bool {
	_, known := rewriteTasks[input.Intent]
	instruction := strings.TrimSpace(input.Instruction)
	length := utf8.RuneCountInString(input.Before) + utf8.RuneCountInString(input.Selection) + utf8.RuneCountInString(input.After)
	if !known || strings.TrimSpace(input.Selection) == "" || length > maxRewriteContext ||
		utf8.RuneCountInString(instruction) > maxRewriteInstruction ||
		(input.Intent == RewriteInstruction) != (instruction != "") ||
		len(input.Limits) > maxRewriteLimits || len(input.Keep) > maxRewriteKeep ||
		(input.Intent == RewriteFit && len(input.Limits) == 0) {
		return false
	}
	return !slices.ContainsFunc(input.Limits, func(limit TextLimit) bool {
		return strings.TrimSpace(limit.Platform) == "" || limit.MaxCharacters <= 0
	})
}

func newRewritePassage(input RewriteInput) (rewritePassage, error) {
	if !input.valid() {
		return rewritePassage{}, ErrInvalidInput
	}
	text := strings.TrimSpace(input.Selection)
	instruction := strings.TrimSpace(input.Instruction)
	start := strings.Index(input.Selection, text)
	passage := rewritePassage{
		intent: input.Intent, before: input.Before, after: input.After, text: text,
		lead: input.Selection[:start], tail: input.Selection[start+len(text):],
		allowed: input.Before + "\n" + input.Selection + "\n" + input.After + "\n" + instruction,
		numbers: rewriteNumber.FindAllString(withoutLinksAndHandles(text), -1),
		limits:  input.Limits, dashes: strings.ContainsAny(text, "—–"),
	}
	for _, item := range append(slices.Clone(input.Keep), linksAndHandles(text)...) {
		if item = strings.TrimSpace(item); item != "" && strings.Contains(text, item) && !slices.Contains(passage.keep, item) {
			passage.keep = append(passage.keep, item)
		}
	}
	return passage, nil
}

func (p rewritePassage) prompt(input RewriteInput) rewritePrompt {
	prompt := rewritePrompt{
		Task: rewriteTasks[p.intent], AuthorInstruction: strings.TrimSpace(input.Instruction),
		Versions:   versionsFor(p.intent, p.text),
		TextBefore: p.before, Selection: p.text, TextAfter: p.after,
		KeepExactly: p.keep, Networks: p.limits,
	}
	// Correcting a typo has nothing to do with how someone sounds.
	if p.intent != RewriteSpelling {
		prompt.Voice = input.Voice
	}
	if p.intent == RewriteFit {
		for _, limit := range p.limits {
			around := providerlimits.TextLength(limit.Platform, p.before+p.lead+p.text+p.tail+p.after) - providerlimits.TextLength(limit.Platform, p.text)
			room := max(1, (limit.MaxCharacters-around)*95/100)
			if prompt.TargetCharacters == 0 || room < prompt.TargetCharacters {
				prompt.TargetCharacters = room
			}
		}
	}
	return prompt
}

type checkedVersions struct {
	accepted  []RewriteVersion
	tooLong   []RewriteVersion
	defects   []string
	unchanged bool
}

// check keeps the versions that respect the author's text and says what was wrong with the rest.
func (p rewritePassage) check(response rewriteResponse) checkedVersions {
	var result checkedVersions
	seen := map[string]bool{p.text: true}
	for _, version := range response.Versions {
		text := strings.TrimSpace(strings.ReplaceAll(version.Text, "\r\n", "\n"))
		if !p.dashes {
			text = normalizeWritingPunctuation(text)
		}
		if text == p.text {
			result.unchanged = p.intent != RewriteFit
		}
		if text == "" || seen[text] {
			continue
		}
		seen[text] = true
		if defect := p.defect(text, version.Removed); defect != "" {
			if !slices.Contains(result.defects, defect) {
				result.defects = append(result.defects, defect)
			}
			continue
		}
		candidate := RewriteVersion{Text: p.lead + text + p.tail, Fits: p.fits(text)}
		if candidate.Fits || p.intent != RewriteFit && !p.growsPastLimit(text) {
			result.accepted = append(result.accepted, candidate)
			continue
		}
		if p.intent == RewriteFit && utf8.RuneCountInString(text) < utf8.RuneCountInString(p.text) {
			result.tooLong = append(result.tooLong, candidate)
		}
		if !slices.Contains(result.defects, "too long") {
			result.defects = append(result.defects, "too long")
		}
	}
	return result
}

func (p rewritePassage) defect(text string, removed []string) string {
	told := p.intent == RewriteInstruction
	for _, item := range p.keep {
		if !strings.Contains(text, item) && (!told || !slices.Contains(removed, item)) {
			return "left out " + item
		}
	}
	for _, item := range linksAndHandles(text) {
		if !strings.Contains(p.allowed, item) {
			return "added a link, mention or hashtag"
		}
	}
	if told {
		return ""
	}
	if defect := p.numberDefect(text); defect != "" {
		return defect
	}
	if mainScript(text) != mainScript(p.text) {
		return "changed the language"
	}
	breaks, original := strings.Count(text, "\n"), strings.Count(p.text, "\n")
	shortens := p.intent == RewriteFit || p.intent == RewriteShorter
	if breaks > original || breaks < original && !shortens {
		return "changed the line breaks"
	}
	return ""
}

func (p rewritePassage) numberDefect(text string) string {
	numbers := rewriteNumber.FindAllString(withoutLinksAndHandles(text), -1)
	known := rewriteNumber.FindAllString(p.allowed, -1)
	for _, number := range numbers {
		// A single digit is usually a number word written shorter.
		if utf8.RuneCountInString(number) > 1 && !slices.Contains(known, number) {
			return "added a number"
		}
	}
	if p.intent == RewriteFit {
		return ""
	}
	for _, number := range p.numbers {
		if !slices.Contains(numbers, number) {
			return "left out the number " + number
		}
	}
	return ""
}

func (p rewritePassage) whole(text string) string {
	return p.before + p.lead + text + p.tail + p.after
}

func (p rewritePassage) fits(text string) bool {
	return !slices.ContainsFunc(p.limits, func(limit TextLimit) bool {
		return providerlimits.TextLength(limit.Platform, p.whole(text)) > limit.MaxCharacters
	})
}

// growsPastLimit reports a version that is over a limit and longer than what was there.
func (p rewritePassage) growsPastLimit(text string) bool {
	return slices.ContainsFunc(p.limits, func(limit TextLimit) bool {
		length := providerlimits.TextLength(limit.Platform, p.whole(text))
		return length > limit.MaxCharacters && length > providerlimits.TextLength(limit.Platform, p.whole(p.text))
	})
}

func linksAndHandles(text string) []string {
	links := rewriteLink.FindAllString(text, -1)
	handles := rewriteHandle.FindAllStringSubmatch(rewriteLink.ReplaceAllString(text, " "), -1)
	found := make([]string, 0, len(links)+len(handles))
	for _, link := range links {
		found = append(found, strings.TrimRight(link, sentenceEnding))
	}
	for _, match := range handles {
		found = append(found, strings.TrimRight(match[1], ".-"))
	}
	return found
}

func withoutLinksAndHandles(text string) string {
	return rewriteHandle.ReplaceAllString(rewriteLink.ReplaceAllString(text, " "), " ")
}

var rewriteScripts = []struct {
	name  string
	table *unicode.RangeTable
}{
	{"latin", unicode.Latin}, {"cyrillic", unicode.Cyrillic}, {"greek", unicode.Greek},
	{"arabic", unicode.Arabic}, {"hebrew", unicode.Hebrew}, {"devanagari", unicode.Devanagari},
	{"thai", unicode.Thai}, {"hangul", unicode.Hangul},
	// Japanese mixes Han and kana freely, so the three count as one.
	{"cjk", unicode.Han}, {"cjk", unicode.Hiragana}, {"cjk", unicode.Katakana},
}

// mainScript names the writing system most of the words use. It catches a translation
// between scripts; within one script the prompt has to hold the language.
func mainScript(text string) string {
	counts := map[string]int{}
	best := ""
	for _, letter := range withoutLinksAndHandles(text) {
		for _, script := range rewriteScripts {
			if unicode.Is(script.table, letter) {
				counts[script.name]++
				if counts[script.name] > counts[best] {
					best = script.name
				}
				break
			}
		}
	}
	return best
}
