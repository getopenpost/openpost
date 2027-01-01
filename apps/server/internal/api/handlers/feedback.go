package handlers

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/services/ratelimit"
)

const feedbackRateLimit = 5
const maxFeedbackRequestBytes = 2 << 20

type FeedbackHandler struct {
	service *feedback.Service
	auth    middleware.Authenticator
}

func NewFeedbackHandler(
	service *feedback.Service,
	authenticator middleware.Authenticator,
) *FeedbackHandler {
	return &FeedbackHandler{
		service: service,
		auth:    authenticator,
	}
}

type FeedbackConfigOutput struct {
	Body feedback.PublicConfig
}

type SubmitFeedbackInput struct {
	Body SubmitFeedbackInputBody
}

type SubmitFeedbackInputBody struct {
	Recipient   string                `json:"recipient,omitempty" doc:"Recipient shown to the sender. A change requires confirmation before resubmitting."`
	WorkspaceID string                `json:"workspace_id,omitempty" maxLength:"96" doc:"Workspace the sender is in. Its name goes along only when they are a member."`
	Category    string                `json:"category" enum:"bug,idea,question" doc:"Report category"`
	Message     string                `json:"message" minLength:"1" maxLength:"4000" doc:"User-written report"`
	Screenshot  *feedback.Screenshot  `json:"screenshot,omitempty" doc:"Optional user-approved PNG or JPEG screenshot"`
	Diagnostics *feedback.Diagnostics `json:"diagnostics,omitempty" doc:"Optional allowlisted diagnostics"`
}

type SubmitFeedbackOutput struct {
	Body struct {
		Queued    bool   `json:"queued"`
		JobID     string `json:"job_id"`
		Recipient string `json:"recipient"`
	}
}

func (h *FeedbackHandler) RegisterRoutes(api huma.API) {
	h.registerConversation(api)
	huma.Register(api, huma.Operation{
		OperationID: "get-feedback-config",
		Method:      http.MethodGet,
		Path:        "/feedback/config",
		Summary:     "Get feedback privacy and destination settings",
		Tags:        []string{"Feedback"},
		Security:    middleware.SessionOnlySecurity,
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
	}, func(_ context.Context, _ *struct{}) (*FeedbackConfigOutput, error) {
		config := h.service.PublicConfig()
		return &FeedbackConfigOutput{Body: config}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:  "submit-feedback",
		Method:       http.MethodPost,
		Path:         "/feedback",
		Summary:      "Queue a user-approved feedback report",
		Description:  "Queues the message and the optional screenshot and diagnostics the user selected. When includes_sender is true in the feedback settings, the recipient also sees the sender's name, email and workspace.",
		Tags:         []string{"Feedback"},
		Security:     middleware.SessionOnlySecurity,
		MaxBodyBytes: maxFeedbackRequestBytes,
		Middlewares:  huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:       []int{400, 409, 413, 429, 503},
	}, func(ctx context.Context, input *SubmitFeedbackInput) (*SubmitFeedbackOutput, error) {
		userID := middleware.GetUserID(ctx)
		config := h.service.PublicConfig()
		if !config.Enabled {
			return nil, huma.Error503ServiceUnavailable("feedback delivery is not configured")
		}
		if input.Body.Recipient != "" && input.Body.Recipient != config.Recipient {
			return nil, huma.Error409Conflict("The feedback recipient changed. Check who will receive your report before sending again.")
		}
		allowed, err := h.service.AllowSubmission(ctx, userID, feedbackRateLimit, time.Minute)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("feedback submission is temporarily unavailable")
		}
		if !allowed {
			return nil, huma.Error429TooManyRequests("feedback limit reached; wait a minute and try again")
		}
		jobID, err := h.service.Enqueue(ctx, feedback.Report{
			Category:    input.Body.Category,
			Message:     input.Body.Message,
			UserID:      userID,
			WorkspaceID: input.Body.WorkspaceID,
			Diagnostics: input.Body.Diagnostics,
			Screenshot:  input.Body.Screenshot,
		})
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				return nil, huma.Error503ServiceUnavailable("feedback delivery is unavailable")
			}
			return nil, huma.Error400BadRequest(err.Error())
		}
		output := &SubmitFeedbackOutput{}
		output.Body.Queued = true
		output.Body.JobID = jobID
		output.Body.Recipient = config.Recipient
		return output, nil
	})
}

// Every accepted report becomes one message to the maintainer.
var feedbackBudget = ratelimit.Budget{Name: "feedback", Total: 60, PerCaller: 10, Window: time.Minute}

// RegisterFeedbackReceiver accepts server-to-server reports only on Hosted.
// Sending installations have no Hosted account. Limit requests before decoding
// a screenshot and cap total forwards across all web replicas.
func RegisterFeedbackReceiver(api huma.API, service *feedback.Service, limiter *ratelimit.Limiter) {
	if !service.ReceivesFeedback() {
		return
	}
	type input struct {
		Body feedback.RelayReport
	}
	huma.Register(api, huma.Operation{
		OperationID:   "ingest-feedback",
		Method:        http.MethodPost,
		Path:          "/feedback/ingest",
		Hidden:        true,
		DefaultStatus: http.StatusNoContent,
		MaxBodyBytes:  maxFeedbackRequestBytes,
		Middlewares: huma.Middlewares{
			func(ctx huma.Context, next func(huma.Context)) {
				if !limiter.Spend(middleware.NetworkCaller(ctx.Context()), feedbackBudget) {
					_ = huma.WriteErr(api, ctx, http.StatusTooManyRequests, "feedback limit reached")
					return
				}
				next(ctx)
			},
		},
	}, func(ctx context.Context, in *input) (*struct{}, error) {
		err := service.Receive(ctx, in.Body)
		if errors.Is(err, feedback.ErrInvalidReport) {
			return nil, huma.Error400BadRequest("invalid feedback report")
		}
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("feedback delivery is unavailable")
		}
		return nil, nil
	})
}
