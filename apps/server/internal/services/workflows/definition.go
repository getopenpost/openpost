package workflows

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/bytebudget"
)

var stepIDPattern = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9_-]{0,63}$`)
var repositoryPattern = regexp.MustCompile(`^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$`)
var fieldToken = regexp.MustCompile(`\{\{\s*(` + referenceRoot + referenceComponent + `*)\s*\}\}`)

func Validate(def Definition, complete bool) error {
	if def.Schema != SchemaVersion {
		return invalid("unsupported workflow schema")
	}
	if _, err := marshalBudgeted(def, maxDefinitionBytes, "workflow is too large"); err != nil {
		if errors.Is(err, ErrSizeLimit) {
			return err
		}
		return invalid("workflow is too large")
	}
	if !slices.Contains([]string{"manual", "github_release", "rss", "rendition_published", "interval", "publication_created", "rendition_failed", "comment_received"}, def.Source.Kind) {
		return invalid("choose a supported source")
	}
	if complete {
		if err := validateSource(def.Source); err != nil {
			return err
		}
		if len(def.Steps) == 0 {
			return invalid("add at least one step")
		}
	}
	validator := definitionValidator{comment: def.Source.Kind == "comment_received", seen: map[string]bool{"source": true}, complete: complete}
	return validator.walk(def.Steps, map[string]bool{"source": true}, 0)
}
func validateSource(source Source) error {
	switch source.Kind {
	case "comment_received":
		return validateCommentSource(source)
	case "interval":
		if source.IntervalMinutes < 5 || source.IntervalMinutes > 43200 {
			return invalid("choose an interval between 5 minutes and 30 days")
		}
	case "github_release":
		if !repositoryPattern.MatchString(source.Repository) {
			return invalid("GitHub repository must be owner/repository")
		}
	case "rss":
		u, err := url.Parse(source.URL)
		if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http") {
			return invalid("enter an HTTP or HTTPS feed URL without credentials")
		}
	}
	return nil
}

type definitionValidator struct {
	comment  bool
	seen     map[string]bool
	count    int
	complete bool
}

func (v *definitionValidator) walk(steps []Step, available map[string]bool, depth int) error {
	if depth > MaxDepth {
		return invalid("branches are nested too deeply")
	}
	for _, step := range steps {
		v.count++
		if v.count > MaxSteps {
			return invalid("a workflow can contain at most 40 steps")
		}
		if !stepIDPattern.MatchString(step.ID) || v.seen[step.ID] {
			return invalid("each step needs a unique, stable ID")
		}
		v.seen[step.ID] = true
		if err := validateStep(step, available, v.complete); err != nil {
			return err
		}
		available[step.ID] = true
		for _, field := range outputFields(step) {
			separator := "."
			if strings.HasPrefix(field, "[") {
				separator = ""
			}
			available[step.ID+separator+field] = true
		}
		if step.Fallback == "review" && !v.comment && v.complete {
			return invalid("Inbox review requires a comment trigger")
		}
		for _, branch := range step.Branches() {
			if len(branch) > 0 {
				if err := v.walk(branch, maps.Clone(available), depth+1); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
func validateStep(step Step, available map[string]bool, complete bool) error {
	if _, supported := requiredInputs[step.Kind]; !supported {
		return invalid("unsupported step kind")
	}
	if len(step.Name) > 100 || len(step.Inputs) > 20 {
		return invalid("step configuration is too large")
	}
	if err := validateBranches(step, complete); err != nil {
		return err
	}
	for name, binding := range step.Inputs {
		if err := validateStepBinding(step.Kind, name, binding, available, complete); err != nil {
			return fmt.Errorf("%s: %s: %w", step.Name, name, err)
		}
	}
	if isCommentAction(step.Kind) {
		if err := validateCommentStep(step); err != nil {
			return err
		}
	}
	if err := validateHTTPAuthentication(step); err != nil {
		return err
	}
	if !complete {
		return nil
	}
	if err := validateJSONInputs(step); err != nil {
		return err
	}
	return validateRequiredInputs(step)
}
func validateBranches(step Step, complete bool) error {
	if step.Kind != KindCondition && step.Kind != KindAIDecision && (len(step.Then) > 0 || len(step.Else) > 0) {
		return invalid("only conditions can contain branches")
	}
	return validateRouter(step, complete)
}
func validateStepBinding(kind, name string, binding Value, available map[string]bool, complete bool) error {
	if kind == KindCode && name == "code" {
		code, ok := binding.Literal.(string)
		if !ok || binding.Reference != "" || len(code) > MaxTextBytes {
			return invalid("JavaScript must be authored directly, with data passed through Input")
		}
		return nil
	}
	if name == "connection_id" && (binding.Reference != "" || strings.Contains(fmt.Sprint(binding.Literal), "{{")) {
		return invalid("choose a saved connection directly")
	}
	if complete && jsonInput(kind, name) && binding.Reference == "" {
		if text, ok := binding.Literal.(string); ok {
			if err := json.Unmarshal([]byte(text), &binding.Literal); err != nil {
				return invalid("must be valid JSON")
			}
		}
	}
	return validateBinding(binding, available, complete)
}
func validateJSONInputs(step Step) error {
	for name, binding := range step.Inputs {
		if jsonInput(step.Kind, name) && binding.Reference == "" {
			value := binding.Literal
			if text, ok := value.(string); ok && json.Unmarshal([]byte(text), &value) != nil {
				return invalid(step.Name + ": " + name + " must be valid JSON")
			}
			if (name == "headers" || name == "query" || name == "fields") && value != nil {
				if _, ok := value.(map[string]any); !ok {
					return invalid(step.Name + ": " + name + " must be a JSON object")
				}
			}
		}
	}
	return nil
}
func validateHTTPAuthentication(step Step) error {
	if step.Kind != KindHTTP {
		return nil
	}
	inputs := map[string]any{}
	for name, binding := range step.Inputs {
		if binding.Reference == "" {
			inputs[name] = binding.Literal
		}
	}
	if err := validateInlineCredentials(inputs); err != nil {
		return invalid(err.Error())
	}
	headers, err := stringMap(inputs["headers"])
	if err != nil {
		return invalid(err.Error())
	}
	for name := range headers {
		if secretHeader(name) {
			return invalid("store authentication in Connections instead of the workflow")
		}
	}
	return nil
}

func validateBinding(binding Value, available map[string]bool, complete bool) error {
	if binding.Reference != "" {
		if binding.Literal != nil {
			return invalid("a field cannot contain both a value and a reference")
		}
		if complete {
			return validateReference(binding.Reference, available)
		}
		return nil
	}
	switch value := binding.Literal.(type) {
	case map[string]any:
		for _, child := range value {
			if err := validateBinding(Value{Literal: child}, available, complete); err != nil {
				return err
			}
		}
	case []any:
		for _, child := range value {
			if err := validateBinding(Value{Literal: child}, available, complete); err != nil {
				return err
			}
		}
	case string:
		return validateTextBinding(value, available, complete)
	}
	return nil
}

func validateTextBinding(text string, available map[string]bool, complete bool) error {
	if len(text) > MaxTextBytes {
		return invalid("field text is too long")
	}
	if !complete {
		return nil
	}
	remainder := bytebudget.NewBuilder(bytebudget.New(MaxTextBytes))
	pos := 0
	for _, loc := range fieldToken.FindAllStringIndex(text, -1) {
		if err := remainder.WriteString(text[pos:loc[0]]); err != nil {
			return invalid("field text is too long")
		}
		pos = loc[1]
	}
	if err := remainder.WriteString(text[pos:]); err != nil {
		return invalid("field text is too long")
	}
	stripped := remainder.String()
	if strings.Contains(stripped, "{{") || strings.Contains(stripped, "}}") {
		return invalid("variable syntax must be {{step.field}}")
	}
	for _, match := range fieldToken.FindAllStringSubmatch(text, -1) {
		if err := validateReference(match[1], available); err != nil {
			return err
		}
	}
	return nil
}

var requiredInputs = map[string][]string{
	KindDraft: {"text"}, KindBuild: {"text"}, KindApproval: {"publication_id"}, KindSchedule: {"publication_id", "revision", "minutes"},
	KindHTTP: {"url", "method"}, KindCode: {"code"}, KindAIText: {"text"}, KindAIDecision: {"text", "instructions"}, KindAIRouter: {"text"}, KindFields: {"fields"}, KindText: {"text", "operation"}, KindJSON: {"text"}, KindFilter: {"items", "field", "operator", "right"}, KindSort: {"items", "field"}, KindLimit: {"items", "limit"}, KindMerge: {"first", "second"}, KindDate: {"date", "format"}, KindURL: {"url", "campaign", "source", "medium"}, KindFeed: {"url"},
	KindPrivateReply: {"engagement_id", "text", "delivery"}, KindCommentHandoff: {"engagement_id"}, KindCommentReply: {"engagement_id", "text", "delivery"}, KindReply: {"rendition_id", "text"}, KindWait: {"minutes"}, KindCondition: {"left", "operator", "right"}, KindMetrics: {"rendition_id"},
	KindCreateLink: {"destination"}, KindLinkReport: {},
}

func validateRequiredInputs(step Step) error {
	if _, repeat := step.Inputs["source_publication_id"]; step.Kind == KindDraft && repeat {
		return validateRepeatSource(step)
	}
	for _, field := range requiredInputs[step.Kind] {
		binding, exists := step.Inputs[field]
		if !exists || (binding.Reference == "" && (binding.Literal == nil || isEmptyText(binding.Literal))) {
			return invalid(step.Name + ": configure " + field)
		}
	}
	return nil
}

func validateRepeatSource(step Step) error {
	source := step.Inputs["source_publication_id"]
	id, ok := source.Literal.(string)
	revision := step.Inputs["source_revision"]
	n, err := number(revision.Literal)
	fixedPost := ok && strings.TrimSpace(id) != "" && !strings.Contains(id, "{{") && source.Reference == ""
	fixedRevision := revision.Reference == "" && err == nil && n >= 1 && n == float64(int(n))
	if len(step.Inputs) != 2 || !fixedPost || !fixedRevision {
		return invalid("choose a saved post and its revision to repeat")
	}
	return nil
}
func invalid(message string) error { return fmt.Errorf("%w: %s", ErrInvalid, message) }

func findStep(steps []Step, matches func(Step) bool) *Step {
	for _, step := range steps {
		if matches(step) {
			return &step
		}
		for _, branch := range step.Branches() {
			if match := findStep(branch, matches); match != nil {
				return match
			}
		}
	}
	return nil
}

// FromSource reports whether the value takes a field of the event that started
// the run, however that field is spelled.
func (v WorkflowValue) FromSource() bool {
	references := []string{v.Reference}
	if text, ok := v.Literal.(string); ok {
		for _, match := range fieldToken.FindAllStringSubmatch(text, -1) {
			references = append(references, match[1])
		}
	}
	return slices.ContainsFunc(references, func(reference string) bool {
		parts, err := referenceParts(reference)
		return err == nil && parts[0] == "source"
	})
}

// HasStep reports whether a step at any depth matches.
func HasStep(steps []Step, matches func(Step) bool) bool {
	return findStep(steps, matches) != nil
}

func validateReference(ref string, available map[string]bool) error {
	parts, err := referenceParts(ref)
	if err != nil {
		return err
	}
	if len(parts) < 2 || len(parts) > 8 || !available[parts[0]] {
		return invalid("field references must point to a preceding step on this path")
	}
	for _, part := range parts {
		if part == "__proto__" || part == "constructor" || part == "prototype" {
			return invalid("invalid field reference")
		}
	}
	if parts[0] != "source" && !available[formatReferenceParts(parts)] {
		for i := 2; i <= len(parts); i++ {
			if available[formatReferenceParts(parts[:i])+".*"] {
				return nil
			}
		}
		return invalid("field " + ref + " does not exist on that step")
	}
	return nil
}

func resolveInputs(step Step, values map[string]any) (map[string]any, error) {
	stepBudget := bytebudget.NewScoped("step", maxResolvedStepInputBytes)
	if err := stepBudget.Reserve(bytebudget.NodeBytes); err != nil {
		return nil, stepInputLimitError(err)
	}
	fields := slices.Sorted(maps.Keys(step.Inputs))
	result := make(map[string]any, len(fields))
	for _, field := range fields {
		if err := reserveMapKey(stepBudget, field); err != nil {
			return nil, stepInputLimitError(err)
		}
		fieldBudget := stepBudget.Child("field", maxResolvedFieldBytes)
		value, err := resolveInputBinding(step.Kind, field, step.Inputs[field], values, fieldBudget)
		if err != nil {
			return nil, err
		}
		result[field] = value
	}
	return result, nil
}

func resolveInputBinding(kind, field string, binding Value, values map[string]any, fieldBudget *bytebudget.Budget) (any, error) {
	if binding.Reference != "" {
		value, err := resolveReference(binding.Reference, values)
		if err != nil {
			return nil, err
		}
		if err := bytebudget.ReserveValue(fieldBudget, value); err != nil {
			return nil, translateInputBudgetError(err)
		}
		return value, nil
	}
	if kind == KindCode && field == "code" {
		if err := bytebudget.ReserveValue(fieldBudget, binding.Literal); err != nil {
			return nil, translateInputBudgetError(err)
		}
		return binding.Literal, nil
	}
	literal := binding.Literal
	if jsonInput(kind, field) {
		if text, ok := literal.(string); ok {
			if err := json.Unmarshal([]byte(text), &literal); err != nil {
				if strings.Contains(err.Error(), "exceeded max depth") {
					return nil, depthLimitError(err)
				}
				return nil, invalid("invalid JSON in " + field)
			}
		}
	}
	value, err := resolveLiteral(literal, values, fieldBudget)
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, translateInputBudgetError(err)
		}
		return nil, err
	}
	return value, nil
}

func reserveMapKey(b *bytebudget.Budget, key string) error {
	return b.Reserve(bytebudget.StringBytes(key) + 1)
}

func resolveLiteral(value any, values map[string]any, budget *bytebudget.Budget) (any, error) {
	return resolveLiteralDepth(value, values, budget, 0)
}

func resolveLiteralDepth(value any, values map[string]any, budget *bytebudget.Budget, depth int) (any, error) {
	switch data := value.(type) {
	case map[string]any:
		return resolveLiteralMap(data, values, budget, depth)
	case []any:
		return resolveLiteralSlice(data, values, budget, depth)
	case string:
		return resolveLiteralString(data, values, budget)
	default:
		if err := bytebudget.ReserveValue(budget, value); err != nil {
			return nil, err
		}
		return value, nil
	}
}

func resolveLiteralMap(data map[string]any, values map[string]any, budget *bytebudget.Budget, depth int) (map[string]any, error) {
	if depth >= bytebudget.MaxJSONDepth {
		return nil, &bytebudget.ExceededError{Scope: "field", DepthExceeded: true}
	}
	if err := budget.Reserve(bytebudget.NodeBytes); err != nil {
		return nil, err
	}
	if err := budget.Check(int64(len(data)) * 3); err != nil {
		return nil, err
	}
	keys := slices.Sorted(maps.Keys(data))
	result := make(map[string]any, len(keys))
	for _, key := range keys {
		if err := reserveMapKey(budget, key); err != nil {
			return nil, err
		}
		resolved, err := resolveLiteralDepth(data[key], values, budget, depth+1)
		if err != nil {
			return nil, err
		}
		result[key] = resolved
	}
	return result, nil
}

func resolveLiteralSlice(data []any, values map[string]any, budget *bytebudget.Budget, depth int) ([]any, error) {
	if depth >= bytebudget.MaxJSONDepth {
		return nil, &bytebudget.ExceededError{Scope: "field", DepthExceeded: true}
	}
	if err := budget.Reserve(bytebudget.NodeBytes); err != nil {
		return nil, err
	}
	if err := budget.Check(int64(len(data)) * bytebudget.NodeBytes); err != nil {
		return nil, err
	}
	result := make([]any, len(data))
	for i, child := range data {
		resolved, err := resolveLiteralDepth(child, values, budget, depth+1)
		if err != nil {
			return nil, err
		}
		result[i] = resolved
	}
	return result, nil
}

func resolveLiteralString(data string, values map[string]any, budget *bytebudget.Budget) (string, error) {
	if err := budget.Reserve(bytebudget.NodeBytes); err != nil {
		return "", err
	}
	return bytebudget.ExpandTemplate(budget, data, fieldToken, func(_ string, subs []string) (string, error) {
		reference := subs[0]
		resolved, err := resolveReference(reference, values)
		if err != nil {
			return "", err
		}
		switch v := resolved.(type) {
		case string:
			return v, nil
		case float64, int, bool:
			return fmt.Sprint(v), nil
		default:
			return "", fmt.Errorf("field %s is not text; choose a whole-value reference", reference)
		}
	})
}

var stepOutputFields = map[string][]string{
	KindDraft:        {"id", "revision", "text", "title", "status", "usage.*"},
	KindBuild:        {"id", "revision", "text", "title", "status", "usage.*"},
	KindApproval:     {"publication_id", "revision", "text", "title", "approved"},
	KindMetrics:      {"likes", "comments", "impressions", "observed_at"},
	KindCondition:    {"matched"},
	KindAIText:       {"text", "usage.*"},
	KindAIDecision:   {"matched", "probability", "reason", "usage.*"},
	KindHTTP:         {"status", "body.*", "headers.*"},
	KindCode:         {"data.*"},
	KindJSON:         {"data.*"},
	KindMerge:        {"data.*"},
	KindFilter:       {"items.*", "count"},
	KindSort:         {"items.*", "count"},
	KindLimit:        {"items.*", "count"},
	KindFeed:         {"items.*", "count"},
	KindText:         {"text", "length"},
	KindDate:         {"text", "timestamp"},
	KindURL:          {"url"},
	KindCreateLink:   {"id", "short_url", "destination", "domain", "slug", "status"},
	KindLinkReport:   {"clicks", "partial", "days", "updated_at", "daily.*", "breakdowns.*"},
	KindSchedule:     {"publication_id", "job_id", "scheduled_at", "status", "renditions.*"},
	KindPrivateReply: {"engagement_id", "job_id", "status", "text", "channel"}, KindCommentHandoff: {"engagement_id", "status"}, KindCommentReply: {"engagement_id", "job_id", "status", "text", "channel"},
	KindReply: {"rendition_id", "job_id", "status"},
	KindWait:  {"until"},
}

func outputFields(step Step) []string {
	if step.Kind == KindAIRouter {
		fields := make([]string, 0, 8+len(step.Routes))
		fields = append(fields, "route", "probability", "margin", "matched", "probabilities", "uncertainty_reason", "usage.*", "status")
		for _, route := range step.Routes {
			fields = append(fields, appendReferencePath("probabilities", route.ID))
		}
		return fields
	}
	if step.Kind != KindFields {
		return stepOutputFields[step.Kind]
	}
	fields, ok := step.Inputs["fields"].Literal.(map[string]any)
	if !ok {
		_ = json.Unmarshal([]byte(fmt.Sprint(step.Inputs["fields"].Literal)), &fields)
	}
	keys := make([]string, 0, len(fields))
	for key := range fields {
		keys = append(keys, appendReferencePath("", key)+".*")
	}
	return keys
}

func resolveReference(ref string, values map[string]any) (any, error) {
	parts, err := referenceParts(ref)
	if err != nil {
		return nil, err
	}
	var current any = values
	for _, part := range parts {
		if list, ok := current.([]any); ok {
			index, err := strconv.Atoi(part)
			if err != nil || index < 0 || index >= len(list) {
				return nil, fmt.Errorf("field %s is unavailable", ref)
			}
			current = list[index]
			continue
		}
		object, ok := current.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("field %s is unavailable", ref)
		}
		current, ok = object[part]
		if !ok {
			return nil, fmt.Errorf("field %s is missing", ref)
		}
		if current == nil {
			return nil, fmt.Errorf("field %s is null; provide a non-null value", ref)
		}
	}
	return current, nil
}

func isEmptyText(value any) bool {
	text, ok := value.(string)
	return ok && strings.TrimSpace(text) == ""
}

func jsonInput(kind, field string) bool {
	return kind == KindFields && field == "fields" || kind == KindHTTP && (field == "headers" || field == "query") || kind == KindCode && field == "data" || slices.Contains([]string{KindFilter, KindSort, KindLimit}, kind) && field == "items" || kind == KindMerge && (field == "first" || field == "second")
}

func validateCommentSource(source Source) error {
	if source.Priority < 0 || source.Priority > 100 {
		return invalid("reply priority must be between 1 and 100")
	}
	if source.PostScope != "" && source.PostScope != "all" && source.PostScope != "selected" {
		return invalid("choose a supported post scope")
	}
	if source.PostScope == "selected" && len(source.RenditionIDs) == 0 && len(source.PostIDs) == 0 {
		return invalid("choose the post or Reel for this campaign")
	}
	if err := validateCommentKeywords(source); err != nil {
		return err
	}
	if len(source.AccountIDs) == 0 {
		return invalid("choose at least one comment account")
	}
	if source.DailyLimit < 1 || source.DailyLimit > 1000 {
		return invalid("set a daily comment run limit between 1 and 1000")
	}
	if source.MatchMode != "" && !slices.Contains([]string{"word", "exact", "contains"}, source.MatchMode) {
		return invalid("choose a supported keyword match")
	}
	return nil
}

func validateCommentKeywords(source Source) error {
	if len(source.AccountIDs) > 50 || len(source.RenditionIDs) > 50 || len(source.PostIDs) > 50 || len(source.Keywords) > 20 || len(source.ExcludedKeywords) > 20 {
		return invalid("comment trigger configuration is too large")
	}
	for _, keyword := range source.ExcludedKeywords {
		if strings.TrimSpace(keyword) == "" || len(keyword) > 100 {
			return invalid("excluded keywords must contain 1 to 100 bytes")
		}
	}
	for _, keyword := range source.Keywords {
		if strings.TrimSpace(keyword) == "" || len(keyword) > 100 {
			return invalid("keywords must contain 1 to 100 bytes")
		}
	}
	return nil
}

func validateCommentStep(step Step) error {
	for name := range step.Inputs {
		if !slices.Contains([]string{"engagement_id", "text", "channel", "delivery"}, name) {
			return invalid("unsupported comment reply field: " + name)
		}
	}
	for name, choices := range map[string][]string{"channel": {"public", "private"}, "delivery": {"review", "automatic", "handoff"}} {
		binding := step.Inputs[name]
		if binding.Reference != "" {
			return invalid("choose reply delivery directly")
		}
		if binding.Literal != nil && !slices.Contains(choices, fmt.Sprint(binding.Literal)) {
			return invalid("choose a supported reply " + name)
		}
	}

	return nil
}
