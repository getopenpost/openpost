// Package automationcatalog owns which REST operations scoped API tokens may
// call and which of those operations automation adapters may expose. It keeps
// vendor-specific labels and controls out of the server contract.
package automationcatalog

import "sort"

type Access string

const (
	AccessRead  Access = "read"
	AccessWrite Access = "write"
)

type Exposure string

const (
	ExposureDisabled Exposure = "disabled"
	ExposureAlpha    Exposure = "alpha"
	ExposureStable   Exposure = "stable"
)

type Effect string

const (
	EffectQuery          Effect = "query"
	EffectLocalMutation  Effect = "local-mutation"
	EffectExternalAction Effect = "external-action"
	EffectDestructive    Effect = "destructive"
)

type RetryPolicy string

const (
	RetryNever               RetryPolicy = "never"
	RetryTransient           RetryPolicy = "transient"
	RetryIdempotentTransient RetryPolicy = "idempotent-transient"
)

type IdempotencyPolicy string

const (
	IdempotencyNone     IdempotencyPolicy = "none"
	IdempotencyNatural  IdempotencyPolicy = "natural"
	IdempotencyOptional IdempotencyPolicy = "optional"
	IdempotencyRequired IdempotencyPolicy = "required"
)

type Pagination struct {
	Style            string `json:"style"`
	CursorParameter  string `json:"cursor_parameter,omitempty"`
	NextCursorHeader string `json:"next_cursor_header,omitempty"`
	HasMoreHeader    string `json:"has_more_header,omitempty"`
	OffsetParameter  string `json:"offset_parameter,omitempty"`
	LimitParameter   string `json:"limit_parameter,omitempty"`
	TotalPath        string `json:"total_path,omitempty"`
}

type ResultExtraction struct {
	BodyPath  string `json:"body_path,omitempty"`
	IDPath    string `json:"id_path,omitempty"`
	JobIDPath string `json:"job_id_path,omitempty"`
}

type SelectorHint struct {
	Parameter   string `json:"parameter"`
	OperationID string `json:"operation_id"`
	ValuePath   string `json:"value_path"`
	LabelPath   string `json:"label_path"`
}

type Operation struct {
	OperationID string `json:"-"`

	Access      Access            `json:"access"`
	Exposure    Exposure          `json:"exposure"`
	Effect      Effect            `json:"effect"`
	Retry       RetryPolicy       `json:"retry"`
	Idempotency IdempotencyPolicy `json:"idempotency"`
	Pagination  *Pagination       `json:"pagination,omitempty"`
	Result      ResultExtraction  `json:"result,omitempty"`
	Selectors   []SelectorHint    `json:"selectors,omitempty"`
}

func (operation Operation) Metadata() map[string]any {
	metadata := map[string]any{
		"access":      string(operation.Access),
		"exposure":    string(operation.Exposure),
		"effect":      string(operation.Effect),
		"retry":       string(operation.Retry),
		"idempotency": string(operation.Idempotency),
	}
	if operation.Pagination != nil {
		metadata["pagination"] = map[string]any{
			"style":              operation.Pagination.Style,
			"cursor_parameter":   operation.Pagination.CursorParameter,
			"next_cursor_header": operation.Pagination.NextCursorHeader,
			"has_more_header":    operation.Pagination.HasMoreHeader,
			"offset_parameter":   operation.Pagination.OffsetParameter,
			"limit_parameter":    operation.Pagination.LimitParameter,
			"total_path":         operation.Pagination.TotalPath,
		}
	}
	if operation.Result.BodyPath != "" || operation.Result.IDPath != "" || operation.Result.JobIDPath != "" {
		result := make(map[string]any, 3)
		if operation.Result.BodyPath != "" {
			result["body_path"] = operation.Result.BodyPath
		}
		if operation.Result.IDPath != "" {
			result["id_path"] = operation.Result.IDPath
		}
		if operation.Result.JobIDPath != "" {
			result["job_id_path"] = operation.Result.JobIDPath
		}
		metadata["result"] = result
	}
	if len(operation.Selectors) > 0 {
		selectors := make([]any, 0, len(operation.Selectors))
		for _, selector := range operation.Selectors {
			selectors = append(selectors, map[string]any{
				"parameter":    selector.Parameter,
				"operation_id": selector.OperationID,
				"value_path":   selector.ValuePath,
				"label_path":   selector.LabelPath,
			})
		}
		metadata["selectors"] = selectors
	}
	return metadata
}

var cursorPage = &Pagination{
	Style:            "cursor",
	CursorParameter:  "cursor",
	NextCursorHeader: "X-Next-Cursor",
	HasMoreHeader:    "X-Has-More",
}

var operations = []Operation{
	read("list-workspaces", ExposureAlpha),
	readDisabled("get-workspace-settings"),
	readDisabled("list-saved-mentions"),
	writeDisabled("save-saved-mention", EffectLocalMutation),
	writeDisabled("delete-saved-mention", EffectDestructive),
	withSelectors(read("list-accounts", ExposureAlpha), workspaceSelector()),
	readDisabled("list-account-providers"),
	withSelectors(read("get-account-destination-options", ExposureAlpha), workspaceSelector(), accountSelector()),
	readDisabled("search-account-publishing-options"),
	withSelectors(read("lookup-account-mentions", ExposureAlpha), workspaceSelector(), accountSelector()),
	withSelectors(read("get-provider-readiness", ExposureAlpha), workspaceSelector()),
	readDisabled("resolve-publishing-capabilities"),
	withSelectors(read("list-social-sets", ExposureAlpha), workspaceSelector()),
	withSelectors(read("get-social-set", ExposureAlpha), workspaceSelector(), socialSetSelector("id")),
	withResult(withPagination(withSelectors(read("list-media", ExposureAlpha), workspaceSelector()), Pagination{
		Style: "offset", OffsetParameter: "offset", LimitParameter: "limit", TotalPath: "total",
	}), ResultExtraction{BodyPath: "media"}),
	readDisabled("get-media-storage"),
	readDisabled("get-media-usage"),
	withSelectors(readPaged("list-publications", ExposureAlpha), workspaceSelector()),
	withSelectors(read("get-publication", ExposureAlpha), workspaceSelector(), publicationSelector()),
	withSelectors(readPaged("list-publication-events", ExposureAlpha), workspaceSelector(), publicationSelector()),
	withSelectors(read("validate-publication", ExposureAlpha), workspaceSelector(), publicationSelector()),
	readDisabled("preview-text-card"),
	withSelectors(read("get-analytics-overview", ExposureAlpha), workspaceSelector()),
	readDisabled("export-analytics"),
	readDisabled("get-analytics-top-posts"),
	readDisabled("get-post-results"),
	withSelectors(read("list-jobs", ExposureAlpha), workspaceSelector()),
	withSelectors(read("list-notifications", ExposureAlpha), workspaceSelector()),
	withSelectors(read("list-engagement", ExposureAlpha), workspaceSelector(), accountSelector()),
	writeDisabled("mark-engagement-read", EffectLocalMutation),
	withSelectors(read("list-conversations", ExposureAlpha), workspaceSelector(), accountSelector()),
	readDisabled("inbox-changes"),
	readDisabled("inbox-summary"),
	readDisabled("get-engagement-item"),
	readDisabled("list-engagement-automation"),
	writeDisabled("stop-engagement-automation", EffectLocalMutation),
	writeDisabled("inbox-activity", EffectLocalMutation),
	writeDisabled("collect-conversation-history", EffectQuery),
	writeDisabled("retry-conversation-message", EffectExternalAction),
	withSelectors(read("list-conversation-messages", ExposureAlpha), workspaceSelector()),
	withSelectors(read("list-growth-recommendations", ExposureAlpha), workspaceSelector(), accountSelector()),
	withSelectors(read("get-repost-automation", ExposureAlpha), workspaceSelector()),
	readDisabled("list-workflows"),
	readDisabled("get-workflow"),
	readDisabled("list-workflow-runs"),
	readDisabled("list-workflow-run-summaries"),
	readDisabled("get-workflow-run"),
	readDisabled("list-workflow-connections"),
	writeDisabled("create-workflow", EffectLocalMutation),
	writeDisabled("save-workflow", EffectLocalMutation),
	writeDisabled("publish-workflow", EffectExternalAction),
	writeDisabled("pause-workflow", EffectLocalMutation),
	writeDisabled("stop-workflow-replies", EffectLocalMutation),
	writeDisabled("start-workflow-run", EffectExternalAction),
	writeDisabled("test-workflow-node", EffectExternalAction),
	writeDisabled("rotate-workflow-connection", EffectLocalMutation),
	writeDisabled("approve-workflow-run", EffectExternalAction),
	writeDisabled("cancel-workflow-run", EffectLocalMutation),
	writeDisabled("retry-workflow-run", EffectExternalAction),
	writeDisabled("sample-workflow-source", EffectQuery),
	writeDisabled("create-workflow-connection", EffectLocalMutation),
	writeDisabled("delete-workflow-connection", EffectDestructive),
	writeDisabled("delete-workflow", EffectDestructive),
	withSelectors(read("read-account-features", ExposureAlpha), workspaceSelector()),
	withSelectors(read("list-voice-profiles", ExposureAlpha), workspaceSelector()),
	withSelectors(read("get-voice-profile", ExposureAlpha), workspaceSelector()),
	withSelectors(read("resolve-effective-voice-profiles", ExposureAlpha), workspaceSelector()),
	withSelectors(read("list-prompts", ExposureAlpha), workspaceSelector()),
	withSelectors(read("get-random-prompt", ExposureAlpha), workspaceSelector()),
	read("get-prompt-categories", ExposureAlpha),
	readDisabled("list-posting-schedules"),
	withSelectors(read("get-next-available-slot", ExposureAlpha), workspaceSelector()),
	readDisabled("list-free-posting-times"),
	readDisabled("get-today"),
	withSelectors(read("search-workspace", ExposureAlpha), workspaceSelector()),
	readDisabled("get-analytics-week"),
	readResult("get-job", ExposureAlpha, ResultExtraction{IDPath: "$.id"}),
	readDisabled("get-notification-preferences"),

	withResult(withPagination(withSelectors(read("list-tracked-links", ExposureAlpha), workspaceSelector()), Pagination{
		Style: "offset", OffsetParameter: "offset", LimitParameter: "limit", TotalPath: "total",
	}), ResultExtraction{BodyPath: "links"}),
	withSelectors(read("get-tracked-link-qr", ExposureAlpha), workspaceSelector(), trackedLinkSelector("id")),
	withSelectors(read("get-link-report", ExposureAlpha), workspaceSelector(), trackedLinkSelector("link_id")),
	// The body request_id is the retry identity.
	withResult(withSelectors(write("create-tracked-links", EffectLocalMutation), workspaceSelector()), ResultExtraction{BodyPath: "links"}),
	// The revision fences a repeated update, so a blind retry would conflict.
	withSelectors(writeOnce("update-tracked-link", EffectLocalMutation), workspaceSelector(), trackedLinkSelector("id")),
	writeDisabled("manage-link-domain", EffectDestructive),

	withSelectors(write("create-publication", EffectLocalMutation), workspaceSelector()),
	withSelectors(write("update-publication", EffectLocalMutation), workspaceSelector(), publicationSelector()),
	withSelectors(write("upsert-publication-renditions", EffectLocalMutation), workspaceSelector(), publicationSelector()),
	withSelectors(write("schedule-publication", EffectLocalMutation), workspaceSelector(), publicationSelector()),
	withSelectors(write("cancel-publication", EffectLocalMutation), workspaceSelector(), publicationSelector()),
	withSelectors(write("publish-publication-now", EffectExternalAction), workspaceSelector(), publicationSelector()),
	writeDisabled("retry-publication-rendition", EffectExternalAction),
	withSelectors(write("retry-failed-publication-renditions", EffectExternalAction), workspaceSelector(), publicationSelector()),
	withSelectors(write("create-media-upload-session", EffectLocalMutation), workspaceSelector()),
	writeNaturallyIdempotent("complete-media-upload-session", ExposureAlpha, EffectLocalMutation),
	writeNaturallyIdempotent("sign-media-upload-session-parts", ExposureDisabled, EffectLocalMutation),
	writeNaturallyIdempotent("abort-media-upload-session", ExposureDisabled, EffectLocalMutation),
	writeDisabled("update-media", EffectLocalMutation),
	writeDisabled("delete-media", EffectDestructive),
	writeDisabled("batch-delete-media", EffectDestructive),
	writeDisabled("restore-media", EffectLocalMutation),
	writeDisabled("update-media-favorite", EffectLocalMutation),
	writeDisabled("retry-media-analysis", EffectLocalMutation),
	writeDisabled("optimize-media-image", EffectLocalMutation),
	writeDisabled("prepare-media-image", EffectLocalMutation),
	writeDisabled("create-social-set", EffectLocalMutation),
	writeDisabled("update-social-set", EffectLocalMutation),
	writeDisabled("delete-social-set", EffectDestructive),
	writeDisabled("create-posting-schedule", EffectLocalMutation),
	writeDisabled("update-posting-schedule", EffectLocalMutation),
	writeDisabled("delete-posting-schedule", EffectDestructive),
	writeDisabled("create-notification-mute", EffectLocalMutation),
	writeDisabled("end-notification-mute", EffectLocalMutation),
}

var byOperationID = indexOperations(operations)

func read(operationID string, exposure Exposure) Operation {
	return Operation{
		OperationID: operationID,
		Access:      AccessRead, Exposure: exposure, Effect: EffectQuery,
		Retry: RetryTransient, Idempotency: IdempotencyNone,
	}
}

func readPaged(operationID string, exposure Exposure) Operation {
	operation := read(operationID, exposure)
	page := *cursorPage
	operation.Pagination = &page
	return operation
}

func readResult(operationID string, exposure Exposure, result ResultExtraction) Operation {
	operation := read(operationID, exposure)
	operation.Result = result
	return operation
}

func readDisabled(operationID string) Operation {
	return read(operationID, ExposureDisabled)
}

func write(operationID string, effect Effect) Operation {
	return Operation{
		OperationID: operationID,
		Access:      AccessWrite, Exposure: ExposureAlpha, Effect: effect,
		Retry: RetryIdempotentTransient, Idempotency: IdempotencyRequired,
	}
}

func writeOnce(operationID string, effect Effect) Operation {
	operation := writeDisabled(operationID, effect)
	operation.Exposure = ExposureAlpha
	return operation
}

func writeDisabled(operationID string, effect Effect) Operation {
	return Operation{
		OperationID: operationID,
		Access:      AccessWrite, Exposure: ExposureDisabled, Effect: effect,
		Retry: RetryNever, Idempotency: IdempotencyNone,
	}
}

func writeNaturallyIdempotent(operationID string, exposure Exposure, effect Effect) Operation {
	return Operation{
		OperationID: operationID,
		Access:      AccessWrite, Exposure: exposure, Effect: effect,
		Retry: RetryTransient, Idempotency: IdempotencyNatural,
	}
}

func withResult(operation Operation, result ResultExtraction) Operation {
	operation.Result = result
	return operation
}

func withPagination(operation Operation, pagination Pagination) Operation {
	operation.Pagination = &pagination
	return operation
}

func withSelectors(operation Operation, selectors ...SelectorHint) Operation {
	operation.Selectors = append(operation.Selectors, selectors...)
	return operation
}

func workspaceSelector() SelectorHint {
	return SelectorHint{Parameter: "workspace_id", OperationID: "list-workspaces", ValuePath: "id", LabelPath: "name"}
}

func accountSelector() SelectorHint {
	return SelectorHint{Parameter: "account_id", OperationID: "list-accounts", ValuePath: "id", LabelPath: "account_username"}
}

func publicationSelector() SelectorHint {
	return SelectorHint{Parameter: "id", OperationID: "list-publications", ValuePath: "id", LabelPath: "title"}
}

func socialSetSelector(parameter string) SelectorHint {
	return SelectorHint{Parameter: parameter, OperationID: "list-social-sets", ValuePath: "id", LabelPath: "name"}
}

func trackedLinkSelector(parameter string) SelectorHint {
	return SelectorHint{Parameter: parameter, OperationID: "list-tracked-links", ValuePath: "id", LabelPath: "short_url"}
}

func indexOperations(items []Operation) map[string]Operation {
	indexed := make(map[string]Operation, len(items))
	for _, operation := range items {
		if operation.OperationID == "" {
			panic("automation catalog contains an empty operation ID")
		}
		if _, exists := indexed[operation.OperationID]; exists {
			panic("automation catalog contains duplicate operation ID: " + operation.OperationID)
		}
		indexed[operation.OperationID] = clone(operation)
	}
	return indexed
}

func Lookup(operationID string) (Operation, bool) {
	operation, ok := byOperationID[operationID]
	return clone(operation), ok
}

func All() []Operation {
	result := make([]Operation, 0, len(byOperationID))
	for _, operation := range byOperationID {
		result = append(result, clone(operation))
	}
	sort.Slice(result, func(i, j int) bool {
		return result[i].OperationID < result[j].OperationID
	})
	return result
}

func clone(operation Operation) Operation {
	if operation.Pagination != nil {
		pagination := *operation.Pagination
		operation.Pagination = &pagination
	}
	operation.Selectors = append([]SelectorHint(nil), operation.Selectors...)
	return operation
}
