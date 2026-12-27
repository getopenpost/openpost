package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"
	"github.com/google/uuid"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/feedback"
)

type FounderHistoryInput struct {
	Before int64 `query:"before" minimum:"1" doc:"Load the page preceding this message ID."`
}
type FounderHistoryOutput struct{ Body feedback.FounderConversation }
type FounderUnreadOutput struct {
	Body struct {
		Unread bool `json:"unread"`
	}
}
type FounderReadInput struct {
	Body struct {
		MessageID string `json:"message_id" pattern:"^[1-9][0-9]{0,18}$"`
	}
}
type FounderSendInput struct {
	Key  string `header:"Idempotency-Key" required:"true" format:"uuid" doc:"Unique per message. Reuse when retrying the same submission."`
	Body SubmitFeedbackInputBody
}

func (h *FeedbackHandler) registerConversation(api huma.API) {
	const path = "/feedback/conversation"
	operation := func(id, method, suffix, summary string) huma.Operation {
		return huma.Operation{
			OperationID: id, Method: method, Path: path + suffix, Summary: summary, Tags: []string{"Feedback"},
			Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth), func(ctx huma.Context, next func(huma.Context)) {
				if !h.service.ChatHosted() {
					_ = huma.WriteErr(api, ctx, 404, "conversation unavailable")
					return
				}
				if middleware.GetTokenID(ctx.Context()) != "" || middleware.GetClientID(ctx.Context()) != "" {
					_ = huma.WriteErr(api, ctx, 403, "sign in to OpenPost to use founder chat")
					return
				}
				ctx.SetHeader("Cache-Control", "private, no-store")
				next(ctx)
			}},
		}
	}
	huma.Register(api, operation("get-founder-conversation", http.MethodGet, "", "Read your conversation with the founder"), func(ctx context.Context, in *FounderHistoryInput) (*FounderHistoryOutput, error) {
		page, err := h.service.Conversation(ctx, middleware.GetUserID(ctx), in.Before)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("cannot load messages")
		}
		return &FounderHistoryOutput{Body: page}, nil
	})
	huma.Register(api, operation("get-founder-unread", http.MethodGet, "/unread", "Check for unread founder replies"), func(ctx context.Context, _ *struct{}) (*FounderUnreadOutput, error) {
		unread, err := h.service.Unread(ctx, middleware.GetUserID(ctx))
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("cannot check for replies")
		}
		out := &FounderUnreadOutput{}
		out.Body.Unread = unread
		return out, nil
	})
	huma.Register(api, operation("read-founder-reply", http.MethodPost, "/read", "Mark founder replies read through a displayed reply"), func(ctx context.Context, in *FounderReadInput) (*struct{}, error) {
		id, err := strconv.ParseInt(in.Body.MessageID, 10, 64)
		if err != nil || id < 1 {
			return nil, huma.Error400BadRequest("invalid message ID")
		}
		if h.service.MarkRead(ctx, middleware.GetUserID(ctx), id) != nil {
			return nil, huma.Error503ServiceUnavailable("cannot mark reply read")
		}
		return nil, nil
	})
	send := operation("send-founder-message", http.MethodPost, "", "Send a message to the founder")
	send.MaxBodyBytes = maxFeedbackRequestBytes
	send.Errors = []int{400, 409, 413, 429, 503}
	send.Description = "Queues a message in your own conversation. Your name, current workspace name and any screenshot or diagnostics you select are shared with the founder on Discord."
	huma.Register(api, send, h.sendFounderMessage)
}

func (h *FeedbackHandler) sendFounderMessage(ctx context.Context, in *FounderSendInput) (*struct{}, error) {
	cfg := h.service.PublicConfig()
	if !cfg.ConversationEnabled {
		return nil, huma.Error503ServiceUnavailable("founder chat is unavailable")
	}
	if cfg.ConversationRecipient != in.Body.Recipient {
		return nil, huma.Error409Conflict("conversation recipient changed")
	}
	key, err := uuid.Parse(in.Key)
	if err != nil {
		return nil, huma.Error400BadRequest("invalid message key")
	}
	err = h.service.EnqueueChat(ctx, key.String(), feedback.Report{UserID: middleware.GetUserID(ctx), Category: in.Body.Category, Message: in.Body.Message, WorkspaceID: in.Body.WorkspaceID, Screenshot: in.Body.Screenshot, Diagnostics: in.Body.Diagnostics})
	switch {
	case errors.Is(err, feedback.ErrChatConflict):
		return nil, huma.Error409Conflict(err.Error())
	case errors.Is(err, feedback.ErrChatLimit):
		return nil, huma.Error429TooManyRequests("wait a minute before sending another message")
	case errors.Is(err, feedback.ErrInvalidReport):
		return nil, huma.Error400BadRequest(err.Error())
	case err != nil:
		return nil, huma.Error503ServiceUnavailable("cannot send message")
	}
	return nil, nil
}
