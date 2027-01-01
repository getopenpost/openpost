package handlers

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/people"
	"github.com/uptrace/bun"
)

type GetPersonInput struct {
	WorkspaceID    string `query:"workspace_id" required:"true"`
	ItemID         string `query:"item_id" doc:"A comment, mention or review they wrote. Send this or conversation_id."`
	ConversationID string `query:"conversation_id" doc:"A direct conversation with them"`
}

type PersonFound struct {
	Person *people.Person `json:"person,omitempty" doc:"Omitted when nothing can be said about who this is, such as an anonymous review or a network whose comments expire"`
}

type GetPersonOutput struct{ Body PersonFound }

type ListRegularsInput struct {
	WorkspaceID string `query:"workspace_id" required:"true"`
	Days        int    `query:"days" minimum:"0" maximum:"3650" default:"90" doc:"The last days to count, today included. Zero counts everything stored."`
}

type RegularPeople struct {
	Items []people.Regular `json:"items" nullable:"false" doc:"Up to 50 people who wrote on at least two days, most days first"`
}

type ListRegularsOutput struct{ Body RegularPeople }

type PersonHistoryInput struct {
	PersonID    string `path:"person_id" maxLength:"2000"`
	WorkspaceID string `query:"workspace_id" required:"true"`
	Cursor      string `query:"cursor" maxLength:"400"`
}

type PersonHistoryOutput struct{ Body people.History }

type SetPersonNoteInput struct {
	PersonID string `path:"person_id" maxLength:"2000"`
	Body     struct {
		WorkspaceID      string `json:"workspace_id" required:"true"`
		Text             string `json:"text" maxLength:"280" doc:"One line. Empty removes the note."`
		ExpectedRevision int    `json:"expected_revision" minimum:"0" doc:"The revision you read, or 0 when there was no note"`
	}
}

type PersonNote struct {
	Note *people.Note `json:"note,omitempty"`
}

type SetPersonNoteOutput struct{ Body PersonNote }

type peopleHandler struct{ service *people.Service }

// RegisterPeopleRoutes serves who someone is to the workspace. readsHistory
// reports whether an account's conversations may have older messages to read.
func RegisterPeopleRoutes(api huma.API, db *bun.DB, auth middleware.Authenticator, readsHistory func(context.Context, models.SocialAccount) bool) {
	h := peopleHandler{service: people.New(db, readsHistory)}
	operation := func(id, method, path, summary string, errors ...int) huma.Operation {
		return huma.Operation{OperationID: id, Method: method, Path: path, Summary: summary, Tags: []string{tagEngagement},
			Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, auth)}, Errors: append(errors, 403, 500)}
	}
	huma.Register(api, operation("get-person", http.MethodGet, "/people/person", "Read who wrote a comment, mention, review or message", 400, 404), h.get)
	huma.Register(api, operation("list-regulars", http.MethodGet, "/people/regulars", "List the people who come back most"), h.regulars)
	huma.Register(api, operation("list-person-history", http.MethodGet, "/people/{person_id}/history", "List what a person wrote and what was answered", 400, 404), h.history)
	huma.Register(api, operation("set-person-note", http.MethodPut, "/people/{person_id}/note", "Write, change or remove the note about a person", 400, 404, 409), h.setNote)
}

func (h peopleHandler) get(ctx context.Context, input *GetPersonInput) (*GetPersonOutput, error) {
	person, err := h.service.Of(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID, input.ItemID, input.ConversationID)
	if err != nil {
		return nil, peopleHTTPError(err, "failed to load this person")
	}
	return &GetPersonOutput{Body: PersonFound{Person: person}}, nil
}

func (h peopleHandler) regulars(ctx context.Context, input *ListRegularsInput) (*ListRegularsOutput, error) {
	regulars, err := h.service.Regulars(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID, input.Days)
	if err != nil {
		return nil, peopleHTTPError(err, "failed to load regulars")
	}
	return &ListRegularsOutput{Body: RegularPeople{Items: regulars}}, nil
}

func (h peopleHandler) history(ctx context.Context, input *PersonHistoryInput) (*PersonHistoryOutput, error) {
	history, err := h.service.History(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.WorkspaceID, input.PersonID, input.Cursor)
	if err != nil {
		return nil, peopleHTTPError(err, "failed to load this person's history")
	}
	return &PersonHistoryOutput{Body: history}, nil
}

func (h peopleHandler) setNote(ctx context.Context, input *SetPersonNoteInput) (*SetPersonNoteOutput, error) {
	note, err := h.service.SetNote(ctx, workspaceActor(ctx, middleware.GetUserID(ctx)), input.Body.WorkspaceID, input.PersonID, input.Body.Text, input.Body.ExpectedRevision)
	if err != nil {
		return nil, peopleHTTPError(err, "failed to save the note")
	}
	return &SetPersonNoteOutput{Body: PersonNote{Note: note}}, nil
}

func peopleHTTPError(err error, fallback string) error {
	switch {
	case errors.Is(err, people.ErrForbidden):
		return huma.Error403Forbidden(people.ErrForbidden.Error())
	case errors.Is(err, people.ErrNotFound):
		return huma.Error404NotFound(people.ErrNotFound.Error())
	case errors.Is(err, people.ErrInvalid):
		return huma.Error400BadRequest(people.ErrInvalid.Error())
	case errors.Is(err, people.ErrConflict):
		return huma.Error409Conflict(people.ErrConflict.Error())
	default:
		return huma.Error500InternalServerError(fallback)
	}
}
