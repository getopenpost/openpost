package handlers

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/operational/logging"
	"github.com/openpost/backend/internal/services/aiusage"
)

// ErrorModel is the RFC 9457 problem details body for every product API
// error. Code is stable across releases so clients can branch on it; Detail
// is the human explanation and may change wording.
type ErrorModel struct {
	huma.ErrorModel
	cause   error
	ResetAt string                         `json:"reset_at,omitempty" doc:"When the AI allowance starts again, in UTC."`
	Code    string                         `json:"code" example:"not_found" doc:"A stable, machine-readable error code. Clients branch on this value rather than on detail text."`
	Issues  []capabilities.ValidationIssue `json:"issues,omitempty" doc:"What stops a post from going out, for each account and field, when a request to publish or schedule it is refused."`
}

// Stable problem codes. Status-derived codes cover errors without a more
// specific meaning; domain codes name a condition clients can act on.
const (
	problemBadRequest           = "bad_request"
	problemUnauthorized         = "unauthorized"
	problemPaymentRequired      = "payment_required"
	problemForbidden            = "forbidden"
	problemNotFound             = "not_found"
	problemMethodNotAllowed     = "method_not_allowed"
	problemConflict             = "conflict"
	problemGone                 = "gone"
	problemPreconditionFailed   = "precondition_failed"
	problemPayloadTooLarge      = "payload_too_large"
	problemUnsupportedMediaType = "unsupported_media_type"
	problemValidationFailed     = "validation_failed"
	problemPreconditionRequired = "precondition_required"
	problemRateLimited          = "rate_limited"
	problemInternal             = "internal_error"
	problemNotImplemented       = "not_implemented"
	problemBadGateway           = "bad_gateway"
	problemServiceUnavailable   = "service_unavailable"
	problemGatewayTimeout       = "gateway_timeout"

	problemWorkspaceIDRequired       = "workspace_id_required"
	problemWorkspaceAccessDenied     = "workspace_access_denied"
	problemWorkspaceRoleRequired     = "workspace_role_required"
	problemWorkspaceAccessUnverified = "workspace_access_unverified"
	problemPlanRequired              = "plan_required"
	problemPlanActive                = "plan_active"
	problemWorkspaceOutsideScope     = "workspace_outside_token_scope"
	problemAccountNotGranted         = "account_not_granted"
	problemAccountGrantsUnverified   = "account_grants_unverified"
	// The network cannot start its sign-in until someone changes this server's setup.
	problemProviderSetupRequired = "provider_setup_required"
	problemProviderAppRefused    = "provider_app_refused"
	problemScheduledPostLimit    = "scheduled_post_limit"
	problemSocialAccountLimit    = "social_account_limit"
	// The account's network has no way to take this reply.
	problemReplyUnavailable = "reply_unavailable"
	// Another service kept OpenPost from answering; see outsideCall.
	problemOutsideUnreachable = "provider_unreachable"
	problemOutsideFailing     = "provider_failing"
	problemOutsideSignIn      = "provider_sign_in_required"
	problemOutsideRefused     = "provider_access_refused"
	problemOutsideMissing     = "provider_item_missing"
	problemFailedDependency   = "failed_dependency"
	// This installation does not have the feature.
	problemNotSetUp = "not_set_up"
	// Nothing works until the database answers again.
	problemDatabaseUnavailable = "database_unavailable"
)

var statusProblemCodes = map[int]string{
	http.StatusBadRequest:            problemBadRequest,
	http.StatusUnauthorized:          problemUnauthorized,
	http.StatusPaymentRequired:       problemPaymentRequired,
	http.StatusForbidden:             problemForbidden,
	http.StatusNotFound:              problemNotFound,
	http.StatusMethodNotAllowed:      problemMethodNotAllowed,
	http.StatusConflict:              problemConflict,
	http.StatusGone:                  problemGone,
	http.StatusPreconditionFailed:    problemPreconditionFailed,
	http.StatusRequestEntityTooLarge: problemPayloadTooLarge,
	http.StatusUnsupportedMediaType:  problemUnsupportedMediaType,
	http.StatusUnprocessableEntity:   problemValidationFailed,
	http.StatusFailedDependency:      problemFailedDependency,
	http.StatusPreconditionRequired:  problemPreconditionRequired,
	http.StatusTooManyRequests:       problemRateLimited,
	http.StatusInternalServerError:   problemInternal,
	http.StatusNotImplemented:        problemNotImplemented,
	http.StatusBadGateway:            problemBadGateway,
	http.StatusServiceUnavailable:    problemServiceUnavailable,
	http.StatusGatewayTimeout:        problemGatewayTimeout,
}

// statusProblemCode returns the stable code for a status without a more
// specific domain code.
func statusProblemCode(status int) string {
	if code, ok := statusProblemCodes[status]; ok {
		return code
	}
	if status >= http.StatusInternalServerError {
		return problemInternal
	}
	return problemBadRequest
}

// newProblem builds a problem with an explicit stable code.
func newProblem(status int, code, detail string) *ErrorModel {
	return &ErrorModel{
		ErrorModel: huma.ErrorModel{Status: status, Title: http.StatusText(status), Detail: detail},
		Code:       code,
	}
}

// missingProblem answers a lookup that failed. Only something that is not there
// is missing. Any other failure is ours, so an outage never tells someone that
// their post or account is gone.
func missingProblem(err error, missing string) error {
	if errors.Is(err, sql.ErrNoRows) {
		return huma.Error404NotFound(missing)
	}
	return huma.Error500InternalServerError("OpenPost could not load this. Try again.", err)
}

func allowanceProblem(err error) *ErrorModel {
	var exhausted *aiusage.Exhausted
	if !errors.As(err, &exhausted) {
		return nil
	}
	problem := newProblem(http.StatusPaymentRequired, exhausted.Code(), exhausted.Error())
	if !exhausted.Reset.IsZero() {
		problem.ResetAt = exhausted.Reset.UTC().Format(time.RFC3339)
	}
	return problem
}

func newStatusProblem(status int, msg string, errs ...error) huma.StatusError {
	problem := newProblem(status, statusProblemCode(status), msg)
	if status >= http.StatusInternalServerError {
		problem.cause = errors.Join(errs...)
		return problem
	}
	for _, err := range errs {
		if err != nil {
			problem.Add(err)
		}
	}
	return problem
}

// TrackServerProblem runs before Huma wraps a response with its schema.
// Status errors returned directly from handlers bypass NewErrorWithContext.
func TrackServerProblem(ctx huma.Context, status string, body any) (any, error) {
	if !strings.HasPrefix(status, "5") {
		return body, nil
	}
	if err, ok := body.(error); ok {
		var problem *ErrorModel
		if errors.As(err, &problem) && problem.cause != nil {
			err = problem.cause
		}
		logging.RecordCause(ctx.Context(), err)
	}
	return body, nil
}

// InstallProblemDetails makes every Huma error, including request validation
// and the huma.ErrorNNN helpers, a problem with a stable code. The server and
// the OpenAPI generator call it before registering operations so the
// published ErrorModel schema matches the responses.
func InstallProblemDetails() {
	huma.NewError = newStatusProblem
	huma.NewErrorWithContext = func(_ huma.Context, status int, msg string, errs ...error) huma.StatusError {
		return newStatusProblem(status, msg, errs...)
	}
}

// writeProblem renders a problem for Echo routes outside Huma. The legacy
// error member repeats detail for clients written before problem details.
func writeProblem(c echo.Context, status int, code, detail string) error {
	if code == "" {
		code = statusProblemCode(status)
	}
	if status >= http.StatusInternalServerError {
		logging.RecordCause(c.Request().Context(), errors.New(detail))
	}
	c.Response().Header().Set(echo.HeaderContentType, "application/problem+json")
	return c.JSON(status, map[string]any{
		"title":    http.StatusText(status),
		"status":   status,
		"detail":   detail,
		"code":     code,
		fieldError: detail,
	})
}

// writeProblemError renders a problem returned by a shared check, such as
// requireWorkspaceLevel, on an Echo route.
func writeProblemError(c echo.Context, err error) error {
	var problem *ErrorModel
	if errors.As(err, &problem) {
		written := writeProblem(c, problem.Status, problem.Code, problem.Detail)
		if problem.cause != nil {
			logging.RecordCause(c.Request().Context(), problem.cause)
		}
		return written
	}
	return writeProblem(c, http.StatusInternalServerError, problemInternal, http.StatusText(http.StatusInternalServerError))
}

// ProblemHTTPErrorHandler renders Echo errors on API paths as problems and
// leaves protocol, media and page routes with the fallback handler.
func ProblemHTTPErrorHandler(fallback echo.HTTPErrorHandler) echo.HTTPErrorHandler {
	return func(err error, c echo.Context) {
		if c.Response().Committed || !strings.HasPrefix(c.Request().URL.Path, "/api/") {
			fallback(err, c)
			return
		}
		status := http.StatusInternalServerError
		detail := http.StatusText(status)
		if httpErr, ok := err.(*echo.HTTPError); ok {
			status = httpErr.Code
			switch message := httpErr.Message.(type) {
			case string:
				detail = message
			case map[string]string:
				detail = message[fieldError]
			default:
				detail = http.StatusText(status)
			}
		}
		if c.Request().Method == http.MethodHead {
			_ = c.NoContent(status)
			return
		}
		_ = writeProblem(c, status, "", detail)
	}
}

// DatabaseNotReady is what a readiness check answers while the database does
// not. The app reads its code to tell this outage from any other.
func DatabaseNotReady(cause error) error {
	problem := newProblem(http.StatusServiceUnavailable, problemDatabaseUnavailable, "database is not ready")
	problem.cause = cause
	return problem
}

// ExplainLostDatabase names an unreachable database in the answer to a request
// it stopped. Handlers word such a failure as their own, because they do not
// see why a query failed.
func ExplainLostDatabase(ctx huma.Context, _ string, body any) (any, error) {
	problem, ok := body.(*ErrorModel)
	if ok && problem.Code != problemDatabaseUnavailable &&
		problem.Status >= http.StatusInternalServerError && database.Lost(ctx.Context()) {
		problem.Code = problemDatabaseUnavailable
		problem.Detail = "OpenPost cannot reach its database right now. Try again in a moment."
	}
	return body, nil
}
