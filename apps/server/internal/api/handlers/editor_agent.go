package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const editorAgentSessionsPath = "/editor-agent/sessions"

type EditorAgentHandler struct {
	db    *bun.DB
	auth  middleware.Authenticator
	relay *editoragent.Relay
}

func NewEditorAgentHandler(db *bun.DB, auth middleware.Authenticator) *EditorAgentHandler {
	return &EditorAgentHandler{db: db, auth: auth, relay: editoragent.NewRelay(db)}
}

type editorAgentRegisterInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1"`
		ProjectID   string `json:"project_id" minLength:"1"`
		EditorKind  string `json:"editor_kind" enum:"video,image"`
		ProjectName string `json:"project_name,omitempty" maxLength:"200"`
		Storage     string `json:"storage,omitempty" enum:"local,cloud"`
		Revision    string `json:"revision,omitempty" maxLength:"128"`
		TabID       string `json:"tab_id,omitempty" maxLength:"100"`
	}
}

type editorAgentRegisterOutput struct {
	Body struct {
		Session editoragent.Session `json:"session"`
		Epoch   string              `json:"epoch"`
	}
}

type editorAgentSessionInput struct {
	SessionID string `path:"session_id"`
	Epoch     string `query:"epoch" required:"true"`
}

type editorAgentNextInput struct {
	SessionID string `path:"session_id"`
	Epoch     string `query:"epoch" required:"true"`
	// WaitMS turns the poll into a long-poll. 0 (default) answers immediately;
	// values above editoragent.MaxLeaseWait clamp.
	WaitMS int `query:"wait_ms" doc:"Hold the poll open up to this many milliseconds (0-25000, larger values clamp) until a request is queued."`
}

type editorAgentRequestInput struct {
	SessionID string `path:"session_id"`
	RequestID string `path:"request_id"`
	Epoch     string `query:"epoch" required:"true"`
}

type editorAgentRespondInput struct {
	SessionID string `path:"session_id"`
	RequestID string `path:"request_id"`
	Body      struct {
		Epoch  string          `json:"epoch"`
		Result json.RawMessage `json:"result"`
		Error  json.RawMessage `json:"error"`
		// State is the editor state after applying the request; it refreshes
		// the session metadata agents see in editor_sessions.
		State *struct {
			Revision    string `json:"revision,omitempty" maxLength:"128"`
			ProjectName string `json:"project_name,omitempty" maxLength:"200"`
		} `json:"state,omitempty"`
	}
}

type editorAgentRequestOutput struct {
	Body *editoragent.Request
}

type editorAgentNextOutput struct {
	Body struct {
		Request *editoragent.Request `json:"request"`
	}
}

type editorAgentEmptyOutput struct {
	Body struct {
		OK bool `json:"ok"`
	}
}

func (h *EditorAgentHandler) RegisterRoutes(api huma.API) {
	auth := huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}
	huma.Register(api, huma.Operation{
		OperationID: "register-editor-agent-session", Method: http.MethodPost, Path: editorAgentSessionsPath,
		Summary: "Connect an open browser editor to agent tools", Tags: []string{"Editor Agent"},
		Security: middleware.SessionOnlySecurity, Middlewares: auth, MaxBodyBytes: 4096, Errors: []int{400, 401, 403},
	}, h.register)
	huma.Register(api, huma.Operation{
		OperationID: "poll-editor-agent-session", Method: http.MethodGet, Path: editorAgentSessionsPath + "/{session_id}/next",
		Summary: "Poll the next operation for the open editor", Tags: []string{"Editor Agent"},
		Security: middleware.SessionOnlySecurity, Middlewares: auth, Errors: []int{401, 403, 404},
	}, h.next)
	huma.Register(api, huma.Operation{
		OperationID: "get-editor-agent-browser-request", Method: http.MethodGet, Path: editorAgentSessionsPath + "/{session_id}/requests/{request_id}",
		Summary: "Check cancellation before applying an editor operation", Tags: []string{"Editor Agent"},
		Security: middleware.SessionOnlySecurity, Middlewares: auth, Errors: []int{401, 403, 404},
	}, h.request)
	huma.Register(api, huma.Operation{
		OperationID: "respond-editor-agent-request", Method: http.MethodPost, Path: editorAgentSessionsPath + "/{session_id}/requests/{request_id}/response",
		Summary: "Return the result of a live editor operation", Tags: []string{"Editor Agent"},
		Security: middleware.SessionOnlySecurity, Middlewares: auth, MaxBodyBytes: 2 * 1024 * 1024, Errors: []int{400, 401, 403, 404},
	}, h.respond)
	huma.Register(api, huma.Operation{
		OperationID: "close-editor-agent-session", Method: http.MethodDelete, Path: editorAgentSessionsPath + "/{session_id}",
		Summary: "Disconnect an editor from agent tools", Tags: []string{"Editor Agent"},
		Security: middleware.SessionOnlySecurity, Middlewares: auth, Errors: []int{401, 403, 404},
	}, h.close)
}

func (h *EditorAgentHandler) browserUser(ctx context.Context) (string, error) {
	userID := middleware.GetUserID(ctx)
	if userID == "" || middleware.GetSessionID(ctx) == "" {
		return "", huma.Error401Unauthorized("An active browser session is required")
	}
	return userID, nil
}

func (h *EditorAgentHandler) register(ctx context.Context, input *editorAgentRegisterInput) (*editorAgentRegisterOutput, error) {
	userID, err := h.browserUser(ctx)
	if err != nil {
		return nil, err
	}
	if err := requireWorkspaceLevel(ctx, h.db, input.Body.WorkspaceID, userID, workspaceaccess.LevelEdit); err != nil {
		return nil, err
	}
	session, err := h.relay.Register(ctx, input.Body.WorkspaceID, middleware.Actor(ctx), editoragent.RegisterInput{
		ProjectID: input.Body.ProjectID, EditorKind: input.Body.EditorKind,
		ProjectName: input.Body.ProjectName, Storage: input.Body.Storage,
		Revision: input.Body.Revision, TabID: input.Body.TabID,
	})
	if err != nil {
		return nil, huma.Error400BadRequest("Invalid editor session")
	}
	output := new(editorAgentRegisterOutput)
	output.Body.Session = *session
	output.Body.Epoch = session.Epoch
	return output, nil
}

func editorAgentBrowserError(err error) error {
	if errors.Is(err, editoragent.ErrSessionUnavailable) || errors.Is(err, editoragent.ErrRequestUnavailable) {
		return huma.Error404NotFound("Editor session or request is unavailable")
	}
	if errors.Is(err, editoragent.ErrResultTooLarge) {
		return huma.Error400BadRequest("Invalid or oversized editor result")
	}
	return err
}

func (h *EditorAgentHandler) next(ctx context.Context, input *editorAgentNextInput) (*editorAgentNextOutput, error) {
	userID, err := h.browserUser(ctx)
	if err != nil {
		return nil, err
	}
	wait := time.Duration(min(max(input.WaitMS, 0), int(editoragent.MaxLeaseWait/time.Millisecond))) * time.Millisecond
	request, err := h.relay.LeaseNext(ctx, input.SessionID, userID, input.Epoch, wait)
	if err != nil {
		return nil, editorAgentBrowserError(err)
	}
	output := new(editorAgentNextOutput)
	output.Body.Request = request
	return output, nil
}

func (h *EditorAgentHandler) request(ctx context.Context, input *editorAgentRequestInput) (*editorAgentRequestOutput, error) {
	userID, err := h.browserUser(ctx)
	if err != nil {
		return nil, err
	}
	request, err := h.relay.BrowserRequest(ctx, input.SessionID, userID, input.Epoch, input.RequestID)
	if err != nil {
		return nil, editorAgentBrowserError(err)
	}
	return &editorAgentRequestOutput{Body: request}, nil
}

func (h *EditorAgentHandler) respond(ctx context.Context, input *editorAgentRespondInput) (*editorAgentEmptyOutput, error) {
	userID, err := h.browserUser(ctx)
	if err != nil {
		return nil, err
	}
	var state *editoragent.SessionState
	if input.Body.State != nil {
		state = &editoragent.SessionState{Revision: input.Body.State.Revision, ProjectName: input.Body.State.ProjectName}
	}
	if err := h.relay.Respond(ctx, input.SessionID, userID, input.Body.Epoch, input.RequestID, input.Body.Result, input.Body.Error, state); err != nil {
		return nil, editorAgentBrowserError(err)
	}
	output := new(editorAgentEmptyOutput)
	output.Body.OK = true
	return output, nil
}

func (h *EditorAgentHandler) close(ctx context.Context, input *editorAgentSessionInput) (*editorAgentEmptyOutput, error) {
	userID, err := h.browserUser(ctx)
	if err != nil {
		return nil, err
	}
	if err := h.relay.Close(ctx, input.SessionID, userID, input.Epoch); err != nil {
		return nil, editorAgentBrowserError(err)
	}
	output := new(editorAgentEmptyOutput)
	output.Body.OK = true
	return output, nil
}
