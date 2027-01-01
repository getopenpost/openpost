package workflows

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/PuerkitoBio/goquery"
	"github.com/openpost/backend/internal/bytebudget"
	"golang.org/x/net/html"
)

const maxListItems = 1000

func isTransform(kind string) bool {
	return slices.Contains([]string{KindFields, KindText, KindJSON, KindFilter, KindSort, KindLimit, KindMerge, KindDate, KindURL, KindCode}, kind)
}

func textInput(inputs map[string]any, key string) string {
	value, _ := inputs[key].(string)
	return value
}

func transform(ctx context.Context, kind string, inputs map[string]any) (map[string]any, error) {
	var output map[string]any
	var err error
	switch kind {
	case KindCode:
		output, err = executeCode(ctx, textInput(inputs, "code"), inputs["data"])
	case KindFields:
		output, err = transformFields(inputs)
	case KindJSON:
		output, err = transformJSON(inputs)
	case KindText:
		output, err = transformText(inputs)
	case KindFilter, KindSort, KindLimit:
		output, err = transformList(kind, inputs)
	case KindMerge:
		output, err = transformMerge(inputs)
	case KindDate:
		output, err = transformDate(inputs)
	case KindURL:
		output, err = transformURL(inputs)
	default:
		return nil, errors.New("unsupported transform")
	}
	if err != nil {
		return nil, err
	}
	if err := bytebudget.ReserveValue(bytebudget.NewScoped("output", maxStepOutputBytes), output); err != nil {
		return nil, stepOutputLimitError(err)
	}
	return output, nil
}

func transformFields(inputs map[string]any) (map[string]any, error) {
	var output map[string]any
	output, _ = inputs["fields"].(map[string]any)
	if output == nil {
		_ = json.Unmarshal([]byte(textInput(inputs, "fields")), &output)
	}
	if output == nil {
		return nil, errors.New("fields must be a JSON object")
	}
	return output, nil
}

func transformJSON(inputs map[string]any) (map[string]any, error) {
	var data any
	if err := json.Unmarshal([]byte(textInput(inputs, "text")), &data); err != nil {
		if strings.Contains(err.Error(), "exceeded max depth") {
			return nil, depthLimitError(err)
		}
		return nil, errors.New("text is not valid JSON")
	}
	return map[string]any{"data": data}, nil
}

func transformText(inputs map[string]any) (map[string]any, error) {
	budget := bytebudget.NewScoped("output", maxStepOutputBytes)
	// Reserve the {"text":"","length":0} envelope before allocating output text.
	if err := budget.Reserve(24); err != nil {
		return nil, stepOutputLimitError(err)
	}
	text := textInput(inputs, "text")
	var err error
	switch textInput(inputs, "operation") {
	case "trim":
		text = strings.TrimSpace(text)
		err = budget.Reserve(int64(len(text)))
	case "lowercase":
		text, err = bytebudget.ToLower(budget, text)
	case "uppercase":
		text, err = bytebudget.ToUpper(budget, text)
	case "replace":
		text, err = bytebudget.ReplaceAll(budget, text, textInput(inputs, "find"), textInput(inputs, "replacement"))
	case "strip_html":
		text, err = stripHTMLText(text, budget)
		text = strings.TrimSpace(text)
	case "truncate":
		limit, numErr := number(inputs["limit"])
		if numErr != nil || limit < 1 || limit > MaxTextBytes || limit != float64(int(limit)) {
			return nil, errors.New("choose a whole character limit between 1 and 20000")
		}
		text, err = bytebudget.TruncateRunes(budget, text, int(limit))
	default:
		return nil, errors.New("choose a supported text operation")
	}
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, stepOutputLimitError(err)
		}
		return nil, err
	}
	return map[string]any{"text": text, "length": utf8.RuneCountInString(text)}, nil
}

// stripHTMLText strips HTML tags (excluding script and style elements) into a
// budgeted builder, matching goquery's Remove("script,style") + Text().
func stripHTMLText(raw string, budget *bytebudget.Budget) (string, error) {
	if err := budget.Check(0); err != nil {
		return "", err
	}
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(raw))
	if err != nil {
		return "", err
	}
	out := bytebudget.NewBuilder(budget)
	var walk func(*html.Node) error
	walk = func(n *html.Node) error {
		if n.Type == html.ElementNode && (n.Data == "script" || n.Data == "style") {
			return nil
		}
		if n.Type == html.TextNode {
			if err := out.WriteString(n.Data); err != nil {
				return err
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if err := walk(c); err != nil {
				return err
			}
		}
		return nil
	}
	for _, root := range doc.Nodes {
		if err := walk(root); err != nil {
			return "", err
		}
	}
	return out.String(), nil
}

func transformMerge(inputs map[string]any) (map[string]any, error) {
	budget := bytebudget.NewScoped("output", maxStepOutputBytes)
	// Reserve outer {"data":...} wrapper bytes before building merged container.
	if err := budget.Reserve(int64(len(`{"data":}`))); err != nil {
		return nil, stepOutputLimitError(err)
	}
	first, firstList := inputs["first"].([]any)
	second, secondList := inputs["second"].([]any)
	if firstList && secondList {
		if len(first)+len(second) > maxListItems {
			return nil, errors.New("merged list exceeds 1000 items")
		}
		if err := reserveMergedList(budget, first, second); err != nil {
			return nil, stepOutputLimitError(err)
		}
		merged := make([]any, 0, len(first)+len(second))
		merged = append(merged, first...)
		merged = append(merged, second...)
		return map[string]any{"data": merged}, nil
	}
	firstObj, a := inputs["first"].(map[string]any)
	secondObj, b := inputs["second"].(map[string]any)
	if !a || !b {
		return nil, errors.New("merge requires two lists or two objects")
	}
	if err := reserveMergedObject(budget, firstObj, secondObj); err != nil {
		return nil, stepOutputLimitError(err)
	}
	merged := make(map[string]any, len(firstObj)+len(secondObj))
	for k, v := range firstObj {
		merged[k] = v
	}
	for k, v := range secondObj {
		merged[k] = v
	}
	return map[string]any{"data": merged}, nil
}

func reserveMergedList(budget *bytebudget.Budget, first, second []any) error {
	if err := budget.Reserve(bytebudget.NodeBytes); err != nil {
		return err
	}
	for _, list := range [][]any{first, second} {
		for _, item := range list {
			if err := bytebudget.ReserveValue(budget, item); err != nil {
				return err
			}
		}
	}
	return nil
}

func reserveMergedObject(budget *bytebudget.Budget, first, second map[string]any) error {
	if err := budget.Reserve(bytebudget.NodeBytes); err != nil {
		return err
	}
	for k, v := range first {
		if _, overwritten := second[k]; overwritten {
			continue
		}
		if err := reserveMapKey(budget, k); err != nil {
			return err
		}
		if err := bytebudget.ReserveValue(budget, v); err != nil {
			return err
		}
	}
	for k, v := range second {
		if err := reserveMapKey(budget, k); err != nil {
			return err
		}
		if err := bytebudget.ReserveValue(budget, v); err != nil {
			return err
		}
	}
	return nil
}

func transformDate(inputs map[string]any) (map[string]any, error) {
	date, err := time.Parse(time.RFC3339, textInput(inputs, "date"))
	if err != nil {
		return nil, errors.New("date must use ISO 8601, such as 2026-09-28T10:00:00Z")
	}
	zone := textInput(inputs, "timezone")
	if zone == "" {
		zone = "UTC"
	}
	location, err := time.LoadLocation(zone)
	if err != nil {
		return nil, errors.New("choose a valid timezone")
	}
	format, ok := map[string]string{"iso": time.RFC3339, "date": "2006-01-02", "time": "15:04", "readable": "2 January 2006"}[textInput(inputs, "format")]
	if !ok {
		return nil, errors.New("choose a supported date format")
	}
	return map[string]any{"text": date.In(location).Format(format), "timestamp": date.Unix()}, nil
}

func transformURL(inputs map[string]any) (map[string]any, error) {
	address, err := url.Parse(textInput(inputs, "url"))
	if err != nil || address.Host == "" || (address.Scheme != "https" && address.Scheme != "http") || address.User != nil {
		return nil, errors.New("enter an HTTP or HTTPS link")
	}
	query := address.Query()
	for _, field := range []string{"source", "medium", "campaign", "content", "term"} {
		if value := textInput(inputs, field); value != "" {
			query.Set("utm_"+field, value)
		}
	}
	budget := bytebudget.NewScoped("output", maxStepOutputBytes)
	baseURL := *address
	baseURL.RawQuery = ""
	if err := budget.Reserve(bytebudget.NodeBytes + bytebudget.StringBytes("url") + 1 + bytebudget.NodeBytes + int64(len(baseURL.String())+1)); err != nil {
		return nil, stepOutputLimitError(err)
	}
	encodedQuery, err := bytebudget.URLEncodeQuery(budget, query)
	if err != nil {
		return nil, stepOutputLimitError(err)
	}
	address.RawQuery = encodedQuery
	return map[string]any{"url": address.String()}, nil
}

func transformList(kind string, inputs map[string]any) (map[string]any, error) {
	items, ok := inputs["items"].([]any)
	if !ok || len(items) > maxListItems {
		return nil, errors.New("choose a list with at most 1000 items")
	}
	var err error
	switch kind {
	case KindLimit:
		items, err = limitItems(items, inputs)
	case KindFilter:
		items, err = filterItems(items, inputs)
	case KindSort:
		items, err = sortItems(items, inputs)
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": items, "count": len(items)}, nil
}

func limitItems(items []any, inputs map[string]any) ([]any, error) {
	limit, err := number(inputs["limit"])
	if err != nil || limit < 0 || limit > maxListItems || limit != float64(int(limit)) {
		return nil, errors.New("choose a whole item limit between 0 and 1000")
	}
	return slices.Clone(items[:min(len(items), int(limit))]), nil
}

func itemFieldReference(field string) string {
	if strings.HasPrefix(field, "[") && referenceSyntax.MatchString("item"+field) {
		return "item" + field
	}
	return "item." + field
}

// resolveItemField reads one field of a list item. Workflows saved before
// bracket syntax name keys such as "[0]" as written, so a key the item really
// has wins over that syntax.
func resolveItemField(item any, field string) (any, error) {
	reference := itemFieldReference(field)
	if object, ok := item.(map[string]any); ok && strings.HasPrefix(field, "[") {
		first, _, _ := strings.Cut(field, ".")
		if _, literal := object[field]; literal {
			reference = formatReferenceParts([]string{"item", field})
		} else if _, literal := object[first]; literal {
			reference = "item." + field
		}
	}
	return resolveReference(reference, map[string]any{"item": item})
}

func filterItems(items []any, inputs map[string]any) ([]any, error) {
	filtered := []any{}
	field := textInput(inputs, "field")
	for _, item := range items {
		value, err := resolveItemField(item, field)
		if err != nil {
			return nil, err
		}
		matched, err := compare(map[string]any{"left": value, "operator": inputs["operator"], "right": inputs["right"]})
		if err != nil {
			return nil, err
		}
		if matched {
			filtered = append(filtered, item)
		}
	}
	return filtered, nil
}

func sortItems(items []any, inputs map[string]any) ([]any, error) {
	values := make([]any, len(items))
	field := textInput(inputs, "field")
	fieldType := ""
	for i, item := range items {
		value, err := resolveItemField(item, field)
		if err != nil {
			return nil, err
		}
		valueType := ""
		switch value.(type) {
		case float64:
			valueType = "number"
		case string:
			valueType = "text"
		default:
			return nil, fmt.Errorf("item %d field %q must be text or a number", i+1, field)
		}
		if i > 0 && valueType != fieldType {
			return nil, fmt.Errorf("field %q mixes text and numbers; use one type for every item", field)
		}
		fieldType = valueType
		values[i] = value
	}
	indices := make([]int, len(items))
	for i := range indices {
		indices[i] = i
	}
	slices.SortStableFunc(indices, func(a, b int) int {
		order := 0
		switch left := values[a].(type) {
		case float64:
			order = cmp.Compare(left, values[b].(float64))
		case string:
			order = strings.Compare(left, values[b].(string))
		}
		if textInput(inputs, "direction") == "descending" {
			order = -order
		}
		return order
	})
	sorted := make([]any, len(items))
	for i, index := range indices {
		sorted[i] = items[index]
	}
	return sorted, nil
}
