package webhtml

import (
	"context"
	"regexp"
	"strings"

	"github.com/andybalholm/cascadia"
	"golang.org/x/net/html"
)

const (
	// MaxSelectorLength is the longest selector that is read.
	MaxSelectorLength = 240
	// maxMatchSteps caps the elements one selector looks at around one element.
	maxMatchSteps = 4_096
	// maxSelectorWork caps what all selectors of a Matcher cost together, about
	// two seconds. One test of a small element costs 1.
	maxSelectorWork = 100_000_000
	combinators     = " \t\n\r\f>+~"
)

// Matcher tests selectors from strangers on one page. Their work is added up,
// and once it is spent or the context ends, nothing is tested any more.
type Matcher struct {
	ctx     context.Context
	work    int
	weights map[*html.Node]int
}

// NewMatcher returns a Matcher with the whole allowance.
func NewMatcher(ctx context.Context) *Matcher {
	return &Matcher{ctx: ctx, work: maxSelectorWork, weights: map[*html.Node]int{}}
}

// Selector is one selector without commas, cut at its combinators. Cascadia
// only ever tests a single element, so it cannot try the same path twice.
type Selector struct {
	matcher *Matcher
	parts   []selectorPart
	joins   []byte // joins[i] stands between parts[i] and parts[i+1]
	gaveUp  bool   // a test took too many steps, so its answer is not known
}

type selectorPart struct {
	cascadia.Sel
	siblings  bool // the test may look at the element's siblings
	ancestors bool // and at its ancestors with their siblings
	beside    bool // and compare them, not just count them
	options   int  // alternatives inside :not()
}

// pseudoFunctions are the functions that look at most at siblings and ancestors.
var pseudoFunctions = regexp.MustCompile(`(?i):(not|lang|nth-(last-)?(child|of-type))\($`)

// Compile reads a selector. It returns nil for one that would cost too much: a
// long one, or one that searches inside elements. One that is not valid matches
// nothing, as in a browser.
func (m *Matcher) Compile(selector string) *Selector {
	selector = strings.TrimSpace(selector)
	m.work -= 1 + len(selector)/8
	if len(selector) > MaxSelectorLength || m.work < 0 {
		return nil
	}
	compiled := &Selector{matcher: m}
	for more := true; more; {
		part, source, join, rest, affordable := nextPart(selector)
		var err error
		if part.Sel, err = cascadia.Parse(source); err != nil {
			return &Selector{matcher: m}
		}
		if !affordable {
			return nil
		}
		compiled.parts = append(compiled.parts, part)
		if more = join != 0; more {
			compiled.joins = append(compiled.joins, join)
		}
		selector = rest
	}
	return compiled
}

// function is a pseudo-class with arguments, and whether there are combinators
// around it and in the alternatives read so far.
type function struct{ not, around, combined bool }

// nextPart reads up to the first combinator outside brackets. A part is not
// affordable when testing one element with it can mean a search within a search.
//
//nolint:gocyclo // One pass over the characters of a selector.
func nextPart(selector string) (part selectorPart, source string, join byte, rest string, affordable bool) {
	part, affordable = selectorPart{options: 1}, true
	attribute, quote := false, byte(0)
	var inside []function
	first := false    // in an alternative of a function
	combined := false // a combinator in this alternative, or around the function
	for i := 0; i < len(selector); i++ {
		char := selector[i]
		if char == '\\' {
			i += escapeLength(selector[i+1:])
			first = false
			continue
		}
		if quote != 0 || attribute {
			switch {
			case quote == 0 && char == ']':
				attribute = false
			case quote == 0 && (char == '"' || char == '\''):
				quote = char
			case char == quote:
				quote = 0
			}
			continue
		}
		if end := i; strings.IndexByte(combinators, char) >= 0 {
			for i+1 < len(selector) && strings.IndexByte(combinators, selector[i+1]) >= 0 {
				i++
			}
			join := strings.TrimSpace(selector[end : i+1])
			if len(inside) == 0 {
				return part, selector[:end], (join + " ")[0], selector[i+1:], affordable
			}
			if !inside[len(inside)-1].not || join == "" && (first || i+1 == len(selector) || selector[i+1] == ')' || selector[i+1] == ',') {
				continue // not a combinator
			}
			affordable = affordable && !combined // two of them can backtrack
			combined, part.ancestors = true, true
			part.beside = part.beside || strings.ContainsAny(join, "+~")
			continue
		}
		first = false
		switch char {
		case '"', '\'':
			quote = char
		case '[':
			attribute = true
		case ':':
			part.siblings = true
		case '(':
			affordable = affordable && pseudoFunctions.MatchString(selector[:i+1])
			not := strings.HasSuffix(strings.ToLower(selector[:i+1]), ":not(")
			inside = append(inside, function{not: not, around: combined})
			first = true
		case ')', ',':
			if len(inside) == 0 {
				return part, "", 0, "", false // not valid
			}
			last := &inside[len(inside)-1]
			last.combined = last.combined || combined
			if char == ')' {
				combined = last.combined
				inside = inside[:len(inside)-1]
				continue
			}
			part.options++
			first, combined = true, last.around
		}
	}
	return part, selector, 0, "", affordable
}

// escapeLength returns how much of text belongs to the "\" before it: one
// character, or up to six hex digits and a space that ends them.
func escapeLength(text string) int {
	digits := 0
	for digits < min(len(text), 6) && strings.IndexByte("0123456789abcdefABCDEF", text[digits]) >= 0 {
		digits++
	}
	if digits == 0 {
		return 1
	}
	if strings.HasPrefix(text[digits:], "\r\n") {
		return digits + 2
	}
	if digits < len(text) && strings.IndexByte(" \t\n\r\f", text[digits]) >= 0 {
		return digits + 1
	}
	return digits
}

// Count returns how many of nodes match, and stops at limit. It also reports
// whether that is known: a selector that costs too much is not tested.
func (s *Selector) Count(nodes []*html.Node, limit int) (int, bool) {
	if s == nil {
		return 0, false
	}
	count := 0
	for _, node := range nodes {
		if count == limit || s.matcher.ctx.Err() != nil {
			break
		}
		if s.match(node) {
			count++
		}
	}
	return count, !s.gaveUp && s.matcher.work >= 0 && s.matcher.ctx.Err() == nil
}

// Matches reports whether the first of nodes is known to match.
func (s *Selector) Matches(nodes ...*html.Node) bool {
	count, _ := s.Count(nodes[:min(len(nodes), 1)], 1)
	return count == 1
}

// match walks the selector from right to left and keeps every element that
// satisfies the part read so far, nearest first. No element is tested twice for
// one part, so the work cannot multiply.
//
//nolint:gocyclo // One walk for all four combinators.
func (s *Selector) match(node *html.Node) bool {
	last := len(s.parts) - 1
	if last < 0 || !s.test(last, node) {
		return false
	}
	matched, steps := []*html.Node{node}, 0
	for i := last - 1; i >= 0 && len(matched) > 0; i-- {
		next, upward := previousElement, s.joins[i] == ' ' || s.joins[i] == '>'
		if upward {
			next = parentElement
		}
		adjacent := s.joins[i] == '>' || s.joins[i] == '+'
		var found []*html.Node
		var tested *html.Node
		for at, from := range matched {
			if !adjacent && at > 0 && (upward || from.Parent == matched[at-1].Parent) {
				continue // the nearer element has already led past here
			}
			for candidate := next(from); candidate != nil && candidate != tested; candidate = next(candidate) {
				if steps++; steps > maxMatchSteps {
					s.gaveUp = true
					return false
				}
				if s.test(i, candidate) {
					found = append(found, candidate)
				}
				if adjacent {
					tested = candidate
					break
				}
			}
		}
		matched = found
	}
	return len(matched) > 0
}

// test pays for looking at one element, then looks.
func (s *Selector) test(index int, node *html.Node) bool {
	part, matcher := s.parts[index], s.matcher
	price := matcher.weight(node)
	for around := node; part.siblings && around != nil && around.Parent != nil; around = around.Parent {
		siblings := 0
		for sibling := around.Parent.FirstChild; sibling != nil && price < matcher.work; sibling = sibling.NextSibling {
			siblings++
			if part.beside {
				price += matcher.weight(sibling)
			}
		}
		price += siblings/16 + matcher.weight(around) // counting siblings is cheap
		if !part.ancestors {
			break
		}
	}
	matcher.work -= price * part.options
	return matcher.work >= 0 && part.Match(node)
}

// weight is what one look at an element costs: cascadia reads its attributes
// again each time, word by word.
func (m *Matcher) weight(node *html.Node) int {
	weight, known := m.weights[node]
	if !known {
		weight = 1
		for _, attribute := range node.Attr {
			weight += len(attribute.Val)/64 + strings.Count(attribute.Val, " ")
		}
		m.weights[node] = weight
	}
	return weight
}

func parentElement(node *html.Node) *html.Node {
	return node.Parent
}

func previousElement(node *html.Node) *html.Node {
	for node = node.PrevSibling; node != nil && node.Type != html.ElementNode; {
		node = node.PrevSibling
	}
	return node
}
