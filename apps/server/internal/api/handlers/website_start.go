package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"reflect"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/services/ratelimit"
	"github.com/openpost/backend/internal/services/websitestart"
	"github.com/uptrace/bun"
)

const (
	websiteStartHeartbeat  = 10 * time.Second
	websiteReadsPerMinute  = 6
	websiteReadRateMessage = "Too many websites read. Try again in a minute."
)

// WebsiteReader is the reading boundary, so tests can stream known findings.
type WebsiteReader interface {
	Read(context.Context, websitestart.Input, func(websitestart.Event)) error
}

type WebsiteStartHandler struct {
	db      *bun.DB
	auth    middleware.Authenticator
	reader  WebsiteReader
	limiter *ratelimit.Limiter
}

func NewWebsiteStartHandler(db *bun.DB, auth middleware.Authenticator, reader WebsiteReader, limiter *ratelimit.Limiter) *WebsiteStartHandler {
	return &WebsiteStartHandler{db: db, auth: auth, reader: reader, limiter: limiter}
}

type ReadWebsiteInput struct {
	Body struct {
		WorkspaceID string `json:"workspace_id" minLength:"1" doc:"Workspace the reading is for"`
		URL         string `json:"url" minLength:"3" maxLength:"2000" doc:"Public website address. https:// is added when missing"`
	}
}

func (h *WebsiteStartHandler) RegisterRoutes(api huma.API) {
	eventSchema := huma.SchemaFromType(api.OpenAPI().Components.Schemas, reflect.TypeFor[websitestart.Event]())
	huma.Register(api, huma.Operation{
		OperationID: "read-website", Method: http.MethodPost, Path: "/website-start/read",
		Summary:     "Read a website for a starting brand, voice and first posts",
		Description: "Streams newline-delimited JSON events as each finding is known, ending with one done or error event. Nothing is saved: keep a finding through the brand kit, Voice Profile and Publication operations.",
		Responses: map[string]*huma.Response{
			"200": {Description: "NDJSON stream of findings, one JSON object per line", Content: map[string]*huma.MediaType{"application/x-ndjson": {Schema: eventSchema}}},
		},
		Tags:        []string{tagWorkspaces},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)}, MaxBodyBytes: 8 * 1024,
		Errors: []int{400, 401, 403, 429, 503},
	}, h.read)
}

func (h *WebsiteStartHandler) read(ctx context.Context, input *ReadWebsiteInput) (*huma.StreamResponse, error) {
	userID := middleware.GetUserID(ctx)
	allowed, err := workspaceEditAllowed(ctx, h.db, input.Body.WorkspaceID, userID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, huma.Error403Forbidden("workspace edit access required")
	}
	if h.reader == nil {
		return nil, huma.Error503ServiceUnavailable("Website reading is unavailable")
	}
	if h.limiter != nil && !h.limiter.Allow("website-start:"+input.Body.WorkspaceID, websiteReadsPerMinute, time.Minute) {
		return nil, huma.Error429TooManyRequests(websiteReadRateMessage)
	}
	return &huma.StreamResponse{Body: func(response huma.Context) {
		response.SetHeader("Content-Type", "application/x-ndjson")
		response.SetHeader("Cache-Control", "no-store")
		response.SetHeader("X-Accel-Buffering", "no")
		response.SetStatus(http.StatusOK)
		h.stream(response, websitestart.Input{WorkspaceID: input.Body.WorkspaceID, UserID: userID, URL: input.Body.URL})
	}}, nil
}

func (h *WebsiteStartHandler) stream(response huma.Context, input websitestart.Input) {
	writer := response.BodyWriter()
	flusher, _ := writer.(http.Flusher)
	var lock sync.Mutex
	emit := func(event websitestart.Event) {
		encoded, err := json.Marshal(event)
		if err != nil {
			return
		}
		lock.Lock()
		defer lock.Unlock()
		// A failed write means the person left. The request context stops the reading.
		_, _ = writer.Write(append(encoded, '\n'))
		if flusher != nil {
			flusher.Flush()
		}
	}
	emit(websitestart.Event{Type: websitestart.EventStarted})

	finished := make(chan struct{})
	var heartbeat sync.WaitGroup
	heartbeat.Go(func() {
		ticker := time.NewTicker(websiteStartHeartbeat)
		defer ticker.Stop()
		for {
			select {
			case <-finished:
				return
			case <-ticker.C:
				emit(websitestart.Event{Type: websitestart.EventHeartbeat})
			}
		}
	})
	defer heartbeat.Wait()
	defer close(finished)

	err := h.reader.Read(response.Context(), input, emit)
	var failure *websitestart.ReadError
	switch {
	case err == nil:
		emit(websitestart.Event{Type: websitestart.EventDone})
	case errors.Is(err, context.Canceled):
	case errors.As(err, &failure):
		emit(websitestart.Event{Type: websitestart.EventError, Code: failure.Code})
	case errors.Is(err, context.DeadlineExceeded):
		emit(websitestart.Event{Type: websitestart.EventError, Code: websitestart.FailureTimeout})
	default:
		log.Printf("website reading failed (%T)", err)
		emit(websitestart.Event{Type: websitestart.EventError, Code: websitestart.FailureUnavailable})
	}
}
