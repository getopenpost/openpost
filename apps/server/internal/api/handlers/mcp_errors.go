package handlers

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
)

// MCP JSON-RPC error codes. Protocol failures (malformed requests, unknown
// tools and arguments that do not match a tool's schema) use them. Failures
// while a tool runs are returned as isError tool results instead.
const (
	mcpCodeInvalidParams = -32602
	mcpCodeInternal      = -32603
)

// Stable tool error codes for failures without a more specific domain code.
const (
	mcpToolErrorInvalidArguments  = "invalid_arguments"
	mcpToolErrorInternal          = "internal_error"
	mcpToolErrorInsufficientScope = "insufficient_scope"
)

// stableCode returns the machine-readable code an isError result carries.
func (e *mcpError) stableCode() string {
	if e.Kind != "" {
		return e.Kind
	}
	if e.Code == mcpCodeInternal {
		return mcpToolErrorInternal
	}
	return mcpToolErrorInvalidArguments
}

// mcpToolErrorResult turns a failure inside a tool into an MCP tool result
// with isError set, so the model sees what went wrong and can recover. The
// second text block repeats the code and message as JSON for clients that
// branch on the code.
func mcpToolErrorResult(rpcErr *mcpError) map[string]any {
	detail := map[string]string{"code": rpcErr.stableCode(), "message": rpcErr.Message}
	if rpcErr.ResetAt != "" {
		detail["reset_at"] = rpcErr.ResetAt
	}
	payload, _ := json.Marshal(map[string]any{"error": detail})
	return map[string]any{
		"content": []mcpContent{
			{Type: "text", Text: rpcErr.Message},
			{Type: "text", Text: string(payload)},
		},
		"isError": true,
	}
}

// mcpErrorFromProblem keeps a REST problem's stable code and human detail
// when an MCP tool reuses a REST-owned check.
func mcpErrorFromProblem(err error) *mcpError {
	var problem *ErrorModel
	if errors.As(err, &problem) {
		code := mcpCodeInvalidParams
		if problem.Status >= http.StatusInternalServerError {
			code = mcpCodeInternal
		}
		return &mcpError{Code: code, Kind: problem.Code, Message: problem.Detail, ResetAt: problem.ResetAt}
	}
	var status huma.StatusError
	if errors.As(err, &status) {
		code := mcpCodeInvalidParams
		if status.GetStatus() >= http.StatusInternalServerError {
			code = mcpCodeInternal
		}
		return &mcpError{Code: code, Kind: statusProblemCode(status.GetStatus()), Message: status.Error()}
	}
	return &mcpError{Code: mcpCodeInternal, Kind: mcpToolErrorInternal, Message: "the operation failed"}
}
