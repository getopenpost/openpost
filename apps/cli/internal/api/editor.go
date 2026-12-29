package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"github.com/openpost/cli/internal/transport"
)

const (
	mcpProtocolVersion = "2025-06-18"
	mcpEndpointPath    = "/mcp"
	mcpRequestTimeout  = 90 * time.Second
)

// Documented CLI exit codes for scripts and CI.
const (
	ExitOK       = 0
	ExitError    = 1
	ExitUsage    = 2
	ExitAuth     = 3
	ExitNoEditor = 4
	ExitConflict = 5
)

// Canonical joined MCP editor tool names served by /mcp.
const (
	MCPToolEditorSessions       = "editor_sessions"
	MCPToolEditorContext        = "editor_context"
	MCPToolEditorReference      = "editor_reference"
	MCPToolVideoEdit            = "video_edit"
	MCPToolImageEdit            = "image_edit"
	MCPToolPreviewRender        = "preview_render"
	MCPToolMediaFrame           = "media_frame"
	MCPToolExportPreflight      = "export_preflight"
	MCPToolExportStart          = "export_start"
	MCPToolEditorJobStatus      = "editor_job_status"
	MCPToolEditorJobCancel      = "editor_job_cancel"
	MCPToolEditorHistory        = "editor_history"
	MCPToolEditorHistoryInspect = "editor_history_inspect"
)

// EditorPollInterval controls the pause between pending relay polls.
// Tests shorten it so relay polling finishes immediately.
var EditorPollInterval = 250 * time.Millisecond

// CLIError is a structured error with a documented exit code and recovery hint.
type CLIError struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	Hint     string `json:"hint,omitempty"`
	Exit     int    `json:"exit_code"`
	HTTPCode int    `json:"status,omitempty"`
}

func (e *CLIError) Error() string {
	return e.Message
}

// ExitCode returns the process exit status for this error.
func (e *CLIError) ExitCode() int {
	if e.Exit > 0 {
		return e.Exit
	}
	return ExitError
}

// NewCLIError constructs a structured CLIError.
func NewCLIError(exitCode int, code, message, hint string) *CLIError {
	return &CLIError{
		Code:    code,
		Message: message,
		Hint:    hint,
		Exit:    exitCode,
	}
}

// ExitCodeFor returns the documented exit code for any error.
func ExitCodeFor(err error) int {
	if err == nil {
		return ExitOK
	}
	var coded interface{ ExitCode() int }
	if errors.As(err, &coded) {
		return coded.ExitCode()
	}
	if errors.Is(err, ErrAuthRequired) {
		return ExitAuth
	}
	var apiErr *Error
	if errors.As(err, &apiErr) {
		if apiErr.StatusCode == http.StatusUnauthorized || apiErr.StatusCode == http.StatusForbidden {
			return ExitAuth
		}
	}
	return ExitError
}

// EditorTarget carries optional targeting fields forwarded to MCP editor tools.
type EditorTarget struct {
	WorkspaceID      string
	SessionID        string
	ProjectID        string
	ExpectedRevision string
}

func (t EditorTarget) apply(args map[string]any, includeProject, includeRevision bool) {
	if t.WorkspaceID != "" {
		args["workspace_id"] = t.WorkspaceID
	}
	if t.SessionID != "" {
		args["session_id"] = t.SessionID
	}
	if includeProject && t.ProjectID != "" {
		args["project_id"] = t.ProjectID
	}
	if includeRevision && t.ExpectedRevision != "" {
		args["expected_revision"] = t.ExpectedRevision
	}
}

// MCPContentBlock is one content entry returned by an MCP tool call.
type MCPContentBlock struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

// MCPToolResult holds the decoded result of a JSON-RPC tools/call response.
type MCPToolResult struct {
	Content           []MCPContentBlock `json:"content,omitempty"`
	StructuredContent json.RawMessage   `json:"structuredContent,omitempty"`
	IsError           bool              `json:"isError,omitempty"`
}

// EditorSession describes one connected browser editor session.
type EditorSession struct {
	ID          string    `json:"id"`
	WorkspaceID string    `json:"workspace_id"`
	UserID      string    `json:"user_id,omitempty"`
	ProjectID   string    `json:"project_id"`
	EditorKind  string    `json:"editor_kind"`
	ProjectName string    `json:"project_name,omitempty"`
	Storage     string    `json:"storage,omitempty"`
	Revision    string    `json:"revision,omitempty"`
	TabID       string    `json:"tab_id,omitempty"`
	CreatedAt   time.Time `json:"created_at,omitempty"`
	LastSeenAt  time.Time `json:"last_seen_at,omitempty"`
	ExpiresAt   time.Time `json:"expires_at,omitempty"`
}

// EditorContext summarizes the currently connected editor project.
type EditorContext struct {
	ProjectID        string `json:"project_id"`
	ProjectName      string `json:"project_name,omitempty"`
	Storage          string `json:"storage,omitempty"`
	EditorKind       string `json:"editor_kind"`
	Revision         string `json:"revision"`
	ActiveSequenceID string `json:"active_sequence_id,omitempty"`
	ActivePageID     string `json:"active_page_id,omitempty"`
	Canvas           *struct {
		Width  int `json:"width"`
		Height int `json:"height"`
	} `json:"canvas,omitempty"`
	Sequences []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"sequences,omitempty"`
	SelectedLayerIDs []string `json:"selected_layer_ids,omitempty"`
	DurationFrames   int      `json:"duration_frames,omitempty"`
	PlayheadFrame    int      `json:"playhead_frame,omitempty"`
	FPS              float64  `json:"fps,omitempty"`
	SaveState        string   `json:"save_state,omitempty"`
}

// EditorCommandEntry describes one Video Editor command returned by editor_reference.
type EditorCommandEntry struct {
	ID          string         `json:"id"`
	Label       string         `json:"label"`
	Scope       string         `json:"scope"`
	Description string         `json:"description,omitempty"`
	Exclusive   bool           `json:"exclusive"`
	ArgsSchema  map[string]any `json:"args_schema,omitempty"`
}

// EditorCommandPage is one page of Video Editor commands.
type EditorCommandPage struct {
	Revision     string               `json:"revision,omitempty"`
	CommandCount int                  `json:"command_count"`
	Offset       int                  `json:"offset"`
	HasMore      bool                 `json:"has_more"`
	Commands     []EditorCommandEntry `json:"commands"`
}

// EditorRelayResult holds the completed payload of a relay-backed MCP editor call.
type EditorRelayResult struct {
	RequestID string
	Status    string
	Result    json.RawMessage
	Content   []MCPContentBlock
}

// EditorExportJob mirrors the browser export job status returned by export_start and editor_job_status.
type EditorExportJob struct {
	ExportID   string          `json:"export_id"`
	ProjectID  string          `json:"project_id,omitempty"`
	Revision   string          `json:"revision,omitempty"`
	Status     string          `json:"status"`
	Progress   float64         `json:"progress"`
	ETASeconds *int            `json:"eta_seconds,omitempty"`
	Phase      string          `json:"phase,omitempty"`
	Result     json.RawMessage `json:"result,omitempty"`
	Error      string          `json:"error,omitempty"`
	StartedAt  string          `json:"started_at,omitempty"`
	FinishedAt string          `json:"finished_at,omitempty"`
}

// EditorExportArtifact is the completed result field inside EditorExportJob.
type EditorExportArtifact struct {
	ProjectID        string   `json:"project_id,omitempty"`
	SequenceID       string   `json:"sequence_id,omitempty"`
	PageID           string   `json:"page_id,omitempty"`
	Revision         string   `json:"revision,omitempty"`
	Destination      string   `json:"destination,omitempty"`
	FileName         string   `json:"file_name,omitempty"`
	SavedPath        string   `json:"saved_path,omitempty"`
	FileSize         int64    `json:"file_size,omitempty"`
	Storage          string   `json:"storage,omitempty"`
	MediaID          string   `json:"media_id,omitempty"`
	RenderPath       string   `json:"render_path,omitempty"`
	FallbackReason   string   `json:"fallback_reason,omitempty"`
	ReencodedSeconds float64  `json:"reencoded_seconds,omitempty"`
	Warnings         []string `json:"warnings,omitempty"`
}

// EditorPreviewResult holds decoded preview metadata and raw image bytes.
type EditorPreviewResult struct {
	Metadata  json.RawMessage
	ImageData []byte
	MimeType  string
}

var mcpCallID atomic.Int64

type mcpRPCRequest struct {
	JSONRPC string `json:"jsonrpc"`
	ID      int64  `json:"id"`
	Method  string `json:"method"`
	Params  any    `json:"params"`
}

type mcpRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      any             `json:"id,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error,omitempty"`
}

// CallMCPTool invokes a single MCP tool on POST /mcp using JSON-RPC 2.0.
func (c *Client) CallMCPTool(ctx context.Context, tool string, args map[string]any) (*MCPToolResult, error) {
	if args == nil {
		args = map[string]any{}
	}
	u, err := url.Parse(c.BaseURL + mcpEndpointPath)
	if err != nil {
		return nil, NewCLIError(ExitUsage, "invalid_url", fmt.Sprintf("invalid instance URL %s: %v", c.BaseURL, err), "Check your instance URL with `openpost instance list`.")
	}
	if err := transport.ValidateURL(u); err != nil {
		return nil, NewCLIError(ExitUsage, "invalid_url", err.Error(), "Use HTTPS for remote instances, or localhost for local development.")
	}

	payload, err := json.Marshal(mcpRPCRequest{
		JSONRPC: "2.0",
		ID:      mcpCallID.Add(1),
		Method:  "tools/call",
		Params: map[string]any{
			"name":      tool,
			"arguments": args,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("encode MCP request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("MCP-Protocol-Version", mcpProtocolVersion)
	req.Header.Set("User-Agent", c.UserAgent)

	httpClient := *c.HTTP
	if httpClient.Timeout < mcpRequestTimeout {
		httpClient.Timeout = mcpRequestTimeout
	}
	httpClient.CheckRedirect = transport.NoRedirect

	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("MCP request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := transport.ReadResponse(resp)
	if err != nil {
		return nil, fmt.Errorf("read MCP response: %w", err)
	}

	if resp.StatusCode == http.StatusUnauthorized {
		return nil, &CLIError{
			Code:     "unauthorized",
			Message:  "authentication failed when contacting /mcp",
			Hint:     "Run `openpost auth login <instance>` or set OPENPOST_TOKEN.",
			Exit:     ExitAuth,
			HTTPCode: resp.StatusCode,
		}
	}
	if resp.StatusCode == http.StatusForbidden {
		return nil, &CLIError{
			Code:     "forbidden",
			Message:  "token does not have permission for this editor operation",
			Hint:     "Use a CLI token or an MCP token with write access (`mcp:full`).",
			Exit:     ExitAuth,
			HTTPCode: resp.StatusCode,
		}
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(body))
		if msg == "" {
			msg = resp.Status
		}
		return nil, &CLIError{
			Code:     "http_error",
			Message:  fmt.Sprintf("HTTP %d from /mcp: %s", resp.StatusCode, msg),
			Hint:     "Check `openpost instance health` to verify the server is reachable.",
			Exit:     ExitError,
			HTTPCode: resp.StatusCode,
		}
	}

	var rpcResp mcpRPCResponse
	if err := json.Unmarshal(body, &rpcResp); err != nil {
		return nil, fmt.Errorf("decode MCP response: %w", err)
	}
	if rpcResp.Error != nil {
		return nil, classifyMCPError("", rpcResp.Error.Message)
	}

	var toolResult MCPToolResult
	if err := json.Unmarshal(rpcResp.Result, &toolResult); err != nil {
		return nil, fmt.Errorf("decode MCP tool result: %w", err)
	}
	if toolResult.IsError {
		code, msg := parseMCPToolError(toolResult.Content)
		return nil, classifyMCPError(code, msg)
	}
	return &toolResult, nil
}

func parseMCPToolError(content []MCPContentBlock) (string, string) {
	var fallback string
	for _, block := range content {
		if block.Type != "text" || strings.TrimSpace(block.Text) == "" {
			continue
		}
		var envelope struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal([]byte(block.Text), &envelope) == nil && envelope.Error.Message != "" {
			return envelope.Error.Code, envelope.Error.Message
		}
		if fallback == "" {
			fallback = strings.TrimSpace(block.Text)
		}
	}
	if fallback == "" {
		fallback = "editor operation failed"
	}
	return "", fallback
}

func classifyMCPError(code, message string) *CLIError {
	msg := strings.TrimSpace(message)
	if msg == "" {
		msg = "editor operation failed"
	}
	lower := strings.ToLower(msg)
	normCode := strings.ToLower(strings.TrimSpace(code))

	switch {
	case normCode == "insufficient_scope" || strings.Contains(lower, "mcp:read") || strings.Contains(lower, "permission") || strings.Contains(lower, "workspace access"):
		return NewCLIError(ExitAuth, "insufficient_scope", msg, "Use a token with edit access to this workspace.")
	case normCode == "editor_unavailable" || strings.Contains(lower, "no open editor"):
		return NewCLIError(ExitNoEditor, "no_editor", msg, "Open a project in the OpenPost Video or Image Editor and keep that browser tab open.")
	case strings.Contains(lower, "several editors are open"):
		return NewCLIError(ExitNoEditor, "multiple_editors", msg, "Run `openpost editor list`, then `openpost editor use <session>` or pass `--session <id>`.")
	case strings.Contains(lower, "editors are open in several workspaces"):
		return NewCLIError(ExitNoEditor, "multiple_workspaces", msg, "Run `openpost workspace use <name>` or pass `--workspace <name-or-id>`.")
	case strings.Contains(lower, "session unavailable") || strings.Contains(lower, "editor request or session unavailable"):
		return NewCLIError(ExitNoEditor, "session_unavailable", msg, "Run `openpost editor list` to pick an active session, or `openpost editor use --clear` to auto-select.")
	case normCode == "stale_revision" || strings.Contains(lower, "stale_revision") || strings.Contains(lower, "revision changed"):
		return NewCLIError(ExitConflict, "stale_revision", msg, "Inspect the current state with `openpost editor status` and retry with the new revision.")
	case normCode == "wrong_project" || strings.Contains(lower, "project_id does not match"):
		return NewCLIError(ExitConflict, "wrong_project", msg, "The browser tab is showing a different project. Run `openpost editor status` or pass `--project <id>`.")
	case normCode == "history_conflict":
		return NewCLIError(ExitConflict, "history_conflict", msg, "A later change in the browser prevents undoing or redoing this step.")
	case normCode == "export_blocked":
		return NewCLIError(ExitConflict, "export_blocked", msg, "Run `openpost editor check --export` to inspect blockers and suggested fixes.")
	case normCode == "invalid_definition" || normCode == "invalid_plan" || normCode == "invalid-plan" || normCode == "invalid-definition":
		return NewCLIError(ExitConflict, normCode, msg, "Fix the reported fields or shader lines and run the command again.")
	case normCode == "unknown_command" || strings.Contains(lower, "unknown command"):
		return NewCLIError(ExitUsage, "unknown_command", msg, "Run `openpost editor commands` to list commands supported by the connected editor.")
	case normCode == "invalid_operation" || normCode == "invalid_arguments" || normCode == "missing_target" || strings.Contains(lower, "invalid "):
		return NewCLIError(ExitUsage, coalesce(normCode, "invalid_arguments"), msg, "Run `openpost editor commands <name>` to check the accepted arguments.")
	case normCode == "editor_kind_mismatch" || strings.Contains(lower, "editor kind does not match"):
		return NewCLIError(ExitUsage, "editor_kind_mismatch", msg, "Select a matching editor session with `openpost editor list` and `openpost editor use <session>`.")
	default:
		return NewCLIError(ExitError, coalesce(normCode, "editor_error"), msg, "")
	}
}

func coalesce(value, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return fallback
}

type relayEnvelope struct {
	Request struct {
		ID     string          `json:"id"`
		Status string          `json:"status"`
		Result json.RawMessage `json:"result,omitempty"`
		Error  json.RawMessage `json:"error,omitempty"`
	} `json:"request"`
}

// CallEditorRelay calls a relay-backed MCP editor tool and polls editor_job_status
// if the browser is still working on the request.
func (c *Client) CallEditorRelay(ctx context.Context, tool string, args map[string]any) (*EditorRelayResult, error) {
	toolRes, err := c.CallMCPTool(ctx, tool, args)
	if err != nil {
		return nil, err
	}
	workspaceID, _ := args["workspace_id"].(string)
	for {
		var env relayEnvelope
		if err := json.Unmarshal(toolRes.StructuredContent, &env); err != nil {
			return nil, fmt.Errorf("decode editor relay reply: %w", err)
		}
		req := env.Request
		switch req.Status {
		case "completed":
			return &EditorRelayResult{
				RequestID: req.ID,
				Status:    req.Status,
				Result:    req.Result,
				Content:   toolRes.Content,
			}, nil
		case "failed":
			return nil, decodeRelayError(req.Error)
		case "cancelled":
			return nil, NewCLIError(ExitError, "cancelled", "the editor request was canceled", "")
		case "queued", "leased", "cancel_requested":
			if req.ID == "" {
				return nil, fmt.Errorf("editor relay returned pending status %q without a request id", req.Status)
			}
			if EditorPollInterval > 0 {
				timer := time.NewTimer(EditorPollInterval)
				select {
				case <-ctx.Done():
					timer.Stop()
					c.cancelEditorJobBestEffort(workspaceID, req.ID, "")
					return nil, ctx.Err()
				case <-timer.C:
				}
			}
			pollArgs := map[string]any{"request_id": req.ID}
			if workspaceID != "" {
				pollArgs["workspace_id"] = workspaceID
			}
			toolRes, err = c.CallMCPTool(ctx, MCPToolEditorJobStatus, pollArgs)
			if err != nil {
				if ctx.Err() != nil {
					c.cancelEditorJobBestEffort(workspaceID, req.ID, "")
				}
				return nil, err
			}
		default:
			return nil, fmt.Errorf("unexpected editor relay status %q", req.Status)
		}
	}
}

func decodeRelayError(raw json.RawMessage) *CLIError {
	if len(bytes.TrimSpace(raw)) == 0 {
		return NewCLIError(ExitError, "editor_error", "the editor reported an unspecified error", "")
	}
	var obj struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	if json.Unmarshal(raw, &obj) == nil && (obj.Message != "" || obj.Error != "" || obj.Code != "") {
		msg := coalesce(obj.Message, obj.Error)
		if msg == "" {
			msg = obj.Code
		}
		return classifyMCPError(obj.Code, msg)
	}
	var str string
	if json.Unmarshal(raw, &str) == nil && strings.TrimSpace(str) != "" {
		return classifyMCPError("", str)
	}
	return classifyMCPError("", strings.TrimSpace(string(raw)))
}

func (c *Client) cancelEditorJobBestEffort(workspaceID, requestID, exportID string) {
	cancelCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	args := map[string]any{}
	if workspaceID != "" {
		args["workspace_id"] = workspaceID
	}
	if requestID != "" {
		args["request_id"] = requestID
	}
	if exportID != "" {
		args["export_id"] = exportID
	}
	_, _ = c.CallMCPTool(cancelCtx, MCPToolEditorJobCancel, args)
}

// ListEditorSessions calls editor_sessions and returns active browser sessions.
func (c *Client) ListEditorSessions(ctx context.Context, workspaceID string) ([]EditorSession, error) {
	args := map[string]any{}
	if workspaceID != "" {
		args["workspace_id"] = workspaceID
	}
	res, err := c.CallMCPTool(ctx, MCPToolEditorSessions, args)
	if err != nil {
		return nil, err
	}
	var out struct {
		Sessions []EditorSession `json:"sessions"`
	}
	if err := json.Unmarshal(res.StructuredContent, &out); err != nil {
		return nil, fmt.Errorf("decode editor sessions: %w", err)
	}
	if out.Sessions == nil {
		out.Sessions = []EditorSession{}
	}
	return out.Sessions, nil
}

// GetEditorContext reads the active editor project context.
func (c *Client) GetEditorContext(ctx context.Context, target EditorTarget, editorKind string) (*EditorContext, json.RawMessage, error) {
	args := map[string]any{}
	target.apply(args, false, false)
	if editorKind != "" {
		args["editor_kind"] = editorKind
	}
	relay, err := c.CallEditorRelay(ctx, MCPToolEditorContext, args)
	if err != nil {
		return nil, nil, err
	}
	var parsed EditorContext
	if err := json.Unmarshal(relay.Result, &parsed); err != nil {
		return nil, nil, fmt.Errorf("decode editor context: %w", err)
	}
	return &parsed, relay.Result, nil
}

// ListEditorCommands queries the connected Video Editor's live command catalog via editor_reference.
func (c *Client) ListEditorCommands(ctx context.Context, target EditorTarget, query string, offset, limit int) (*EditorCommandPage, error) {
	args := map[string]any{
		"editor_kind": "video",
		"kind":        "command",
	}
	target.apply(args, false, false)
	if strings.TrimSpace(query) != "" {
		args["query"] = strings.TrimSpace(query)
	}
	if offset > 0 {
		args["offset"] = offset
	}
	if limit > 0 {
		args["limit"] = limit
	}
	relay, err := c.CallEditorRelay(ctx, MCPToolEditorReference, args)
	if err != nil {
		return nil, err
	}
	var page EditorCommandPage
	if err := json.Unmarshal(relay.Result, &page); err != nil {
		return nil, fmt.Errorf("decode editor commands: %w", err)
	}
	if page.Commands == nil {
		page.Commands = []EditorCommandEntry{}
	}
	return &page, nil
}

// ListEditorReferenceEntries queries non-command editor reference entries (for example Image Editor actions).
func (c *Client) ListEditorReferenceEntries(ctx context.Context, target EditorTarget, editorKind, entryKind, query string, offset, limit int) (json.RawMessage, error) {
	args := map[string]any{
		"editor_kind": editorKind,
	}
	if entryKind != "" {
		args["kind"] = entryKind
	}
	target.apply(args, false, false)
	if strings.TrimSpace(query) != "" {
		args["query"] = strings.TrimSpace(query)
	}
	if offset > 0 {
		args["offset"] = offset
	}
	if limit > 0 {
		args["limit"] = limit
	}
	res, err := c.CallMCPTool(ctx, MCPToolEditorReference, args)
	if err != nil {
		return nil, err
	}
	return res.StructuredContent, nil
}

// RunEditorBatch sends an atomic batch of actions through video_edit or image_edit.
func (c *Client) RunEditorBatch(ctx context.Context, tool string, target EditorTarget, actions []map[string]any, requestID string) (*EditorRelayResult, error) {
	args := map[string]any{
		"actions": actions,
	}
	target.apply(args, true, true)
	if strings.TrimSpace(requestID) != "" {
		args["request_id"] = strings.TrimSpace(requestID)
	}
	return c.CallEditorRelay(ctx, tool, args)
}

// EditorHistory runs undo or redo through the joined editor_history MCP tool.
func (c *Client) EditorHistory(ctx context.Context, target EditorTarget, action, requestID string) (*EditorRelayResult, error) {
	args := map[string]any{
		"action": action,
	}
	target.apply(args, true, true)
	if strings.TrimSpace(requestID) != "" {
		args["request_id"] = strings.TrimSpace(requestID)
	}
	return c.CallEditorRelay(ctx, MCPToolEditorHistory, args)
}

// RenderEditorPreview renders a composed frame/page (preview_render) or source frame (media_frame).
func (c *Client) RenderEditorPreview(ctx context.Context, tool string, target EditorTarget, extra map[string]any) (*EditorPreviewResult, error) {
	args := map[string]any{}
	for k, v := range extra {
		args[k] = v
	}
	includeProject := tool == MCPToolPreviewRender
	target.apply(args, includeProject, includeProject)
	relay, err := c.CallEditorRelay(ctx, tool, args)
	if err != nil {
		return nil, err
	}
	var imgBytes []byte
	var mimeType string
	for _, block := range relay.Content {
		if block.Type == "image" && block.Data != "" {
			decoded, decErr := base64.StdEncoding.DecodeString(block.Data)
			if decErr != nil {
				return nil, fmt.Errorf("decode preview image: %w", decErr)
			}
			imgBytes = decoded
			mimeType = block.MimeType
			break
		}
	}
	return &EditorPreviewResult{
		Metadata:  relay.Result,
		ImageData: imgBytes,
		MimeType:  mimeType,
	}, nil
}

// PreflightEditorExport calls export_preflight with the given export options.
func (c *Client) PreflightEditorExport(ctx context.Context, target EditorTarget, options map[string]any) (json.RawMessage, error) {
	args := map[string]any{}
	for k, v := range options {
		args[k] = v
	}
	target.apply(args, true, true)
	relay, err := c.CallEditorRelay(ctx, MCPToolExportPreflight, args)
	if err != nil {
		return nil, err
	}
	return relay.Result, nil
}

// StartEditorExport calls export_start and returns the initial export job status.
func (c *Client) StartEditorExport(ctx context.Context, target EditorTarget, options map[string]any) (*EditorExportJob, error) {
	args := map[string]any{}
	for k, v := range options {
		args[k] = v
	}
	target.apply(args, true, true)
	relay, err := c.CallEditorRelay(ctx, MCPToolExportStart, args)
	if err != nil {
		return nil, err
	}
	var job EditorExportJob
	if err := json.Unmarshal(relay.Result, &job); err != nil {
		return nil, fmt.Errorf("decode export start response: %w", err)
	}
	return &job, nil
}

// EditorExportStatus polls export progress through the joined editor_job_status tool.
func (c *Client) EditorExportStatus(ctx context.Context, target EditorTarget, exportID string, waitSeconds int) (*EditorExportJob, error) {
	args := map[string]any{
		"export_id": exportID,
	}
	if waitSeconds > 0 {
		args["wait_seconds"] = waitSeconds
	}
	target.apply(args, true, false)
	relay, err := c.CallEditorRelay(ctx, MCPToolEditorJobStatus, args)
	if err != nil {
		return nil, err
	}
	var job EditorExportJob
	if err := json.Unmarshal(relay.Result, &job); err != nil {
		return nil, fmt.Errorf("decode export status: %w", err)
	}
	return &job, nil
}

// CancelEditorExport aborts a running export through the joined editor_job_cancel tool.
func (c *Client) CancelEditorExport(ctx context.Context, target EditorTarget, exportID string) error {
	args := map[string]any{
		"export_id": exportID,
	}
	target.apply(args, true, false)
	_, err := c.CallMCPTool(ctx, MCPToolEditorJobCancel, args)
	return err
}

// DownloadMedia streams a workspace media file from GET /media/<id> to dst.
func (c *Client) DownloadMedia(ctx context.Context, mediaID string, dst io.Writer) (int64, error) {
	u, err := url.Parse(c.BaseURL + "/media/" + url.PathEscape(mediaID))
	if err != nil {
		return 0, fmt.Errorf("invalid media download URL: %w", err)
	}
	if err := transport.ValidateURL(u); err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return 0, err
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	req.Header.Set("User-Agent", c.UserAgent)

	// Large video exports can outlast the default API timeout; ctx cancels the stream.
	httpClient := *c.HTTP
	httpClient.Timeout = 0
	httpClient.CheckRedirect = transport.NoRedirect

	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, fmt.Errorf("download media failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 8192))
		return 0, responseError(resp.StatusCode, body)
	}
	return io.Copy(dst, resp.Body)
}
