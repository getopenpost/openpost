package handlers

import (
	"context"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/services/ratelimit"
)

// maxDiagnosticsRequestBytes caps a single browser report. Reports are
// metadata only; anything larger is rejected before decoding.
const maxDiagnosticsRequestBytes = 64 << 10

// The web app sends at most 10 reports per page load. An hour of this leaves
// two thirds of the browser reports a server passes on to other people.
var diagnosticsSubmitRule = ratelimit.Per("diagnostics-submit", 10, time.Hour)

// BrowserErrorCode is an error code a person may report. Its schema lists the
// codes a browser can observe, so the API refuses the ones only a server can.
type BrowserErrorCode string

func (BrowserErrorCode) Schema(huma.Registry) *huma.Schema {
	codes := make([]any, 0, len(diagnostics.BrowserErrorCodes))
	for _, code := range diagnostics.BrowserErrorCodes {
		codes = append(codes, code)
	}
	return &huma.Schema{Type: huma.TypeString, Enum: codes}
}

// DiagnosticsHandler serves the instance-local diagnostics channel. Browsers
// report to their own OpenPost instance; the instance administrator owns the
// reporting switch, and only the sanitized diagnostic envelope may leave the
// instance. There is deliberately no direct browser-to-receiver path: when
// the backend is unavailable, browser reports are lost rather than silently
// rerouted.
type DiagnosticsHandler struct {
	reporter *diagnostics.Reporter
	auth     middleware.Authenticator
	limiter  *ratelimit.Limiter
}

func NewDiagnosticsHandler(
	reporter *diagnostics.Reporter,
	authenticator middleware.Authenticator,
) *DiagnosticsHandler {
	if reporter == nil {
		reporter = diagnostics.DisabledReporter()
	}
	return &DiagnosticsHandler{
		reporter: reporter,
		auth:     authenticator,
		// In this process on purpose: diagnostics must keep working, and stay
		// bounded, when the database is the thing failing.
		limiter: ratelimit.New(),
	}
}

type DiagnosticsConfigOutput struct {
	Body diagnostics.Status
}

// DiagnosticsFrame mirrors diagnostics.Frame for OpenAPI generation.
type DiagnosticsFrame struct {
	Module   string `json:"module" maxLength:"240" doc:"Normalized module path and file, never a URL or domain"`
	Function string `json:"function" maxLength:"160" doc:"Function name"`
	Line     int    `json:"line" minimum:"0" doc:"Source line"`
	Column   int    `json:"column,omitempty" minimum:"0" maximum:"1073741824" doc:"Source column, when available"`
}

// SubmitDiagnosticsInputBody is the allowlisted report shape. Only these
// fields are decoded; anything else in the payload is ignored and never
// forwarded. Timestamps the client cannot know (installation, build) are
// stamped by the reporter, not accepted here.
type SubmitDiagnosticsInputBody struct {
	Surface      string             `json:"surface" enum:"browser" doc:"Surface where the failure was observed"`
	Operation    string             `json:"operation" maxLength:"160" doc:"Route template, job type, or operation name"`
	Route        string             `json:"route,omitempty" maxLength:"160" doc:"Route pattern of the page a browser failure happened on, never its address"`
	ErrorCode    BrowserErrorCode   `json:"error_code" doc:"What the browser observed"`
	ErrorKind    string             `json:"error_kind,omitempty" enum:"deadline_exceeded,canceled,not_found,permission_denied,connection_refused,connection_reset,unexpected_eof,dns_error,network_timeout,runtime_error,type_error,reference_error,range_error,syntax_error,quota_exceeded,security_error,not_supported,invalid_state,abort_error,network_error" doc:"Allowlisted error type, never message text"`
	HTTPMethod   string             `json:"http_method,omitempty" enum:"GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS,CONNECT,TRACE" doc:"HTTP request method, when relevant"`
	Provider     string             `json:"provider,omitempty" maxLength:"32" doc:"First-party platform, when relevant"`
	HTTPStatus   int                `json:"http_status,omitempty" minimum:"0" maximum:"599" doc:"HTTP status, when relevant"`
	RetryCount   int                `json:"retry_count,omitempty" minimum:"0" doc:"Retry count, when relevant"`
	AttemptCount int                `json:"attempt_count,omitempty" minimum:"0" doc:"Attempt count, when relevant"`
	Frames       []DiagnosticsFrame `json:"frames,omitempty" maxItems:"24" doc:"Sanitized stack frames without domains or local paths"`
}

type SubmitDiagnosticsInput struct {
	Body SubmitDiagnosticsInputBody
}

type SubmitDiagnosticsOutput struct {
	Body struct {
		Accepted bool `json:"accepted"`
		Enabled  bool `json:"enabled"`
	}
}

func (h *DiagnosticsHandler) RegisterRoutes(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "get-diagnostics-config",
		Method:      http.MethodGet,
		Path:        "/diagnostics/config",
		Summary:     "Get maintainer diagnostics reporting settings",
		Description: "Deprecated: read GET /diagnostics/public-config, which returns the same switch without authentication. Whether this instance sends privacy-limited diagnostic reports to OpenPost. No receiver URL, token, or installation identifier is exposed.",
		Deprecated:  true,
		Tags:        []string{"Diagnostics"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(_ context.Context, _ *struct{}) (*DiagnosticsConfigOutput, error) {
		return &DiagnosticsConfigOutput{Body: h.reporter.PublicConfig()}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:  "submit-diagnostics",
		Method:       http.MethodPost,
		Path:         "/diagnostics/report",
		Summary:      "Submit a sanitized diagnostic report to this instance",
		Description:  "Only the allowlisted diagnostic envelope is accepted. User content, credentials, and request bodies are rejected during validation.",
		Tags:         []string{"Diagnostics"},
		Security:     middleware.SessionOnlySecurity,
		MaxBodyBytes: maxDiagnosticsRequestBytes,
		Middlewares:  huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:       []int{400, 413, 429},
	}, func(ctx context.Context, input *SubmitDiagnosticsInput) (*SubmitDiagnosticsOutput, error) {
		if !h.limiter.Allow(diagnosticsSubmitRule, middleware.UserCaller(ctx)) {
			return nil, huma.Error429TooManyRequests("diagnostics limit reached; try again in an hour")
		}
		frames := make([]diagnostics.Frame, 0, len(input.Body.Frames))
		for _, frame := range input.Body.Frames {
			frames = append(frames, diagnostics.Frame{
				Module:   frame.Module,
				Function: frame.Function,
				Line:     frame.Line,
				Column:   frame.Column,
			})
		}
		now := time.Now().UTC()
		report := diagnostics.Report{
			Surface:      input.Body.Surface,
			Operation:    input.Body.Operation,
			Route:        input.Body.Route,
			ErrorCode:    string(input.Body.ErrorCode),
			ErrorKind:    input.Body.ErrorKind,
			HTTPMethod:   input.Body.HTTPMethod,
			Provider:     input.Body.Provider,
			HTTPStatus:   input.Body.HTTPStatus,
			RetryCount:   input.Body.RetryCount,
			AttemptCount: input.Body.AttemptCount,
			Frames:       frames,
			FirstSeen:    now,
			LastSeen:     now,
		}
		diagnostics.SanitizeReport(&report)
		// The reporter stamps installation, build, and driver context, then
		// revalidates before queueing.
		if err := diagnostics.ValidateReport(reportWithoutIdentity(report)); err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		h.reporter.Relay(report)
		output := &SubmitDiagnosticsOutput{}
		output.Body.Accepted = true
		output.Body.Enabled = h.reporter.Enabled()
		return output, nil
	})
}

// reportWithoutIdentity fills the reporter-stamped fields with placeholders
// so the handler can pre-validate the client-controlled portion before
// queueing. The reporter replaces these values and revalidates.
func reportWithoutIdentity(report diagnostics.Report) diagnostics.Report {
	report.InstallationID = "0123456789abcdef0123456789abcdef"
	report.Version = "0.0.0"
	return report
}
