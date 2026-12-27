package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/services/ownermail"
)

type OwnerEmailInput struct{ Body ownermail.Batch }
type OwnerEmailOutput struct {
	Body struct {
		Queued int `json:"queued"`
	}
}
type OwnerUnsubscribeInput struct {
	Token string `path:"token" minLength:"26" maxLength:"26" pattern:"^[A-Z2-7]+$"`
}
type OwnerUnsubscribeOutput struct {
	ContentType    string `header:"Content-Type"`
	CacheControl   string `header:"Cache-Control"`
	ReferrerPolicy string `header:"Referrer-Policy"`
	Body           []byte
}

func (h *OwnerHandler) registerEmail(api huma.API) {
	op := h.operation(api, "owner-send-email", http.MethodPost, "/email", "Queue a private email for each selected customer")
	op.MaxBodyBytes = 65536
	huma.Register(api, op, h.sendEmail)
	for _, method := range []string{http.MethodGet, http.MethodPost} {
		preview := method == http.MethodGet
		id := "unsubscribe-owner-email"
		if preview {
			id += "-form"
		}
		huma.Register(api, huma.Operation{OperationID: id, Method: method, Path: "/owner-email/unsubscribe/{token}", Tags: []string{"Account"}, Summary: "Manage personal emails from the OpenPost founder", MaxBodyBytes: 4096}, func(ctx context.Context, in *OwnerUnsubscribeInput) (*OwnerUnsubscribeOutput, error) {
			if h.edition != "cloud" {
				return nil, huma.Error404NotFound("not found")
			}
			content := `<p>You won't receive more personal emails from Rodrigo. Account and security emails will still arrive.</p>`
			if preview {
				content = `<p>You'll still receive account and security emails.</p><form method="post"><button>Unsubscribe from Rodrigo’s emails</button></form>`
			} else if _, err := h.db.ExecContext(ctx, `INSERT INTO owner_email_optouts(user_id) SELECT user_id FROM owner_emails WHERE unsubscribe_token=? ON CONFLICT DO NOTHING`, in.Token); err != nil {
				return nil, huma.Error500InternalServerError("could not update email preferences")
			}
			return &OwnerUnsubscribeOutput{ContentType: "text/html; charset=utf-8", CacheControl: "no-store", ReferrerPolicy: "no-referrer", Body: []byte(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>OpenPost email preferences</title><style>body{font:1rem/1.5 system-ui;max-width:30rem;margin:10vh auto;padding:1rem;color-scheme:light dark}button{font:inherit;padding:.6rem 1rem;cursor:pointer}</style><main><h1>OpenPost emails</h1>` + content + `</main></html>`)}, nil
		})
	}
}

func (h *OwnerHandler) sendEmail(ctx context.Context, in *OwnerEmailInput) (*OwnerEmailOutput, error) {
	if !h.emailEnabled {
		return nil, huma.Error503ServiceUnavailable("personal email unavailable")
	}
	err := ownermail.Queue(ctx, h.db, h.ownerID, in.Body)
	switch {
	case errors.Is(err, ownermail.ErrConflict):
		return nil, huma.Error409Conflict("review the selected recipients and message")
	case errors.Is(err, ownermail.ErrInvalid):
		return nil, huma.Error400BadRequest("invalid recipients or message")
	case err != nil:
		return nil, huma.Error500InternalServerError("could not queue email")
	}
	out := new(OwnerEmailOutput)
	out.Body.Queued = len(in.Body.Recipients)
	return out, nil
}
