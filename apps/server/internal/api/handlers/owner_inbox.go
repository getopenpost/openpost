package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/feedback"
)

type OwnerInboxInput struct {
	Query    string `query:"q" maxLength:"160"`
	Status   string `query:"status" enum:"all,needs_reply,waiting,resolved,reminders,customers"`
	Priority string `query:"priority" enum:"urgent,high,normal,low"`
	Offset   int    `query:"offset" minimum:"0"`
}
type OwnerInboxOutput struct{ Body feedback.OwnerInboxList }

type OwnerInboxThreadInput struct {
	UserID     string `path:"user_id"`
	Before     int64  `query:"before" minimum:"1"`
	BeforeNote int64  `query:"before_note" minimum:"1"`
}
type OwnerInboxThreadOutput struct{ Body feedback.OwnerInboxThread }

type OwnerInboxWriteInput struct {
	UserID string `path:"user_id"`
	Body   struct {
		RequestID string `json:"request_id" format:"uuid" doc:"Reuse this ID only to retry the same submission."`
		Text      string `json:"text" minLength:"1" maxLength:"4000"`
	}
}
type OwnerInboxChangeInput struct {
	UserID string `path:"user_id"`
	Body   feedback.InboxChange
}

func (h *OwnerHandler) registerInbox(api huma.API) {
	const thread = "/inbox/{user_id}"
	op := func(id, method, path, summary string) huma.Operation {
		o := h.operation(api, id, method, path, summary)
		o.Errors = append(o.Errors, 400, 404, 409, 503)
		return o
	}
	huma.Register(api, op("list-owner-inbox", http.MethodGet, "/inbox", "Find conversations or verified customers"), func(ctx context.Context, in *OwnerInboxInput) (*OwnerInboxOutput, error) {
		list, err := h.feedback.Inbox(ctx, middleware.GetUserID(ctx), in.Query, in.Status, in.Priority, in.Offset)
		if err != nil {
			return nil, ownerInboxError(err)
		}
		return &OwnerInboxOutput{Body: list}, nil
	})
	huma.Register(api, op("get-owner-inbox-thread", http.MethodGet, thread, "Read a customer's messages and private notes"), func(ctx context.Context, in *OwnerInboxThreadInput) (*OwnerInboxThreadOutput, error) {
		page, err := h.feedback.InboxThread(ctx, middleware.GetUserID(ctx), in.UserID, in.Before, in.BeforeNote)
		if err != nil {
			return nil, ownerInboxError(err)
		}
		return &OwnerInboxThreadOutput{Body: page}, nil
	})
	huma.Register(api, op("send-owner-inbox-message", http.MethodPost, thread+"/messages", "Send an in-app message to a verified customer"), func(ctx context.Context, in *OwnerInboxWriteInput) (*struct{}, error) {
		return nil, ownerInboxError(h.feedback.SendInboxMessage(ctx, middleware.GetUserID(ctx), in.UserID, in.Body.RequestID, in.Body.Text))
	})
	huma.Register(api, op("create-owner-inbox-note", http.MethodPost, thread+"/notes", "Save a private note without contacting the customer"), func(ctx context.Context, in *OwnerInboxWriteInput) (*struct{}, error) {
		return nil, ownerInboxError(h.feedback.AddInboxNote(ctx, middleware.GetUserID(ctx), in.UserID, in.Body.RequestID, in.Body.Text))
	})
	huma.Register(api, op("update-owner-inbox-thread", http.MethodPatch, thread, "Change status, priority or the follow-up reminder"), func(ctx context.Context, in *OwnerInboxChangeInput) (*struct{}, error) {
		return nil, ownerInboxError(h.feedback.UpdateInbox(ctx, middleware.GetUserID(ctx), in.UserID, in.Body))
	})
}

func ownerInboxError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, sql.ErrNoRows):
		return huma.Error404NotFound("customer not found")
	case errors.Is(err, feedback.ErrChatConflict):
		return huma.Error409Conflict("conversation changed, refresh before continuing")
	case errors.Is(err, feedback.ErrInvalidReport):
		return huma.Error400BadRequest("invalid message or reminder")
	default:
		return huma.Error503ServiceUnavailable("inbox unavailable")
	}
}
