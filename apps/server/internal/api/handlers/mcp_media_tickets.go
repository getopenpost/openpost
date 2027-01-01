package handlers

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (h *MCPHandler) renderLocalMediaUpload(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID string `json:"workspace_id"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid render_local_media_upload arguments"}
	}
	// The picker itself changes no state, matching its read-only annotation;
	// the one-use upload ticket is the state-changing step.
	if rpcErr := h.ensureWorkspaceAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Local media upload is ready."}},
		"structuredContent": map[string]any{"workspace_id": input.WorkspaceID},
	}, nil
}

type uploadTicketInput struct {
	WorkspaceID    string `json:"workspace_id"`
	Filename       string `json:"filename"`
	MimeType       string `json:"mime_type"`
	Size           int64  `json:"size"`
	AltText        string `json:"alt_text"`
	IdempotencyKey string `json:"idempotency_key"`
}

func (h *MCPHandler) createLocalMediaUploadTicket(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input uploadTicketInput
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid create_local_media_upload_ticket arguments"}
	}
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	decision, rpcErr := h.workspaceLevelDecision(ctx, userID, input.WorkspaceID, workspaceaccess.LevelEdit)
	if rpcErr != nil {
		return nil, rpcErr
	}
	actor := workspaceActor(ctx, userID)
	if actor.SessionID == "" && actor.TokenID == "" {
		return nil, &mcpError{Code: -32602, Message: "an active upload credential is required"}
	}
	filename := cleanUploadFilename(input.Filename)
	if filename == "" {
		return nil, &mcpError{Code: -32602, Message: "filename is required"}
	}
	if input.Size <= 0 {
		return nil, &mcpError{Code: -32602, Message: "file size is invalid"}
	}
	sizeLimit := mediaUploadSizeLimit("library", filename, input.MimeType)
	if input.Size > sizeLimit {
		return nil, &mcpError{Code: -32602, Message: mediaUploadSizeError(sizeLimit)}
	}
	request, keyed, rpcErr := mcpBuildIdempotencyRequest(ctx, input.WorkspaceID, "create-local-media-upload-ticket", args)
	if rpcErr != nil {
		return nil, rpcErr
	}
	if keyed && h.tokenEncryptor == nil {
		return nil, &mcpError{Code: -32603, Message: "media upload is not configured"}
	}
	now := time.Now().UTC()
	request.ExpiresAt = now.Add(mcpMediaUploadTTL)
	input.Filename = filename
	input.MimeType = strings.TrimSpace(input.MimeType)
	input.AltText = strings.TrimSpace(input.AltText)
	input.IdempotencyKey = ""
	return h.issueUploadTicket(ctx, request, keyed, input, actor.CredentialSnapshot(input.WorkspaceID, decision, now))
}

func (h *MCPHandler) issueUploadTicket(ctx context.Context, request idempotency.Request, keyed bool, input uploadTicketInput, authority workspaceaccess.StoredAuthority) (any, *mcpError) {
	actor := authority.Credential
	// Keep the existing audit columns. Only the complete snapshot authorizes a PUT.
	token := uuid.NewString()
	ticket := models.MCPMediaUploadTicket{
		ID: uuid.NewString(), WorkspaceID: input.WorkspaceID, UserID: actor.UserID,
		SessionID: actor.SessionID, TokenID: actor.TokenID, ClientID: actor.ClientID,
		Filename: input.Filename, MimeType: input.MimeType, Size: input.Size, AltText: input.AltText, ExpiresAt: request.ExpiresAt,
	}
	if keyed {
		token = h.tokenEncryptor.UploadTicket(ticket.ID)
	}
	ticket.TicketHash = hashMCPMediaUploadTicket(token)

	id, err := idempotency.Create(ctx, h.db, request, input, func(ctx context.Context, tx bun.Tx) (string, error) {
		if _, err := tx.NewInsert().Model(&ticket).Exec(ctx); err != nil {
			return "", err
		}
		data, err := json.Marshal(authority)
		if err != nil {
			return "", err
		}
		_, err = tx.ExecContext(ctx, "INSERT INTO mcp_media_upload_authorities (ticket_id, authority) VALUES (?, ?)", ticket.ID, string(data))
		return ticket.ID, err
	})
	if err != nil {
		return nil, mcpIdempotencyError(err, "failed to prepare media upload")
	}
	if id != ticket.ID {
		token = h.tokenEncryptor.UploadTicket(id)
		err = h.db.NewSelect().Model(&ticket).Column("expires_at").
			Where("id = ? AND workspace_id = ? AND user_id = ? AND ticket_hash = ?", id, input.WorkspaceID, actor.UserID, hashMCPMediaUploadTicket(token)).
			Where("consumed_at IS NULL AND expires_at > clock_timestamp()").Scan(ctx)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, &mcpError{Code: -32602, Message: "upload ticket is no longer available"}
		}
		if err != nil {
			return nil, &mcpError{Code: -32603, Message: "failed to prepare media upload"}
		}
	}
	return h.uploadTicketResult(token, ticket), nil
}

func (h *MCPHandler) uploadTicketResult(token string, ticket models.MCPMediaUploadTicket) map[string]any {
	expiry := ticket.ExpiresAt.UTC().Format(time.RFC3339)
	return map[string]any{
		"content":           []mcpContent{{Type: "text", Text: "Secure local media upload prepared."}},
		"structuredContent": map[string]any{"ready": true, "expires_at": expiry},
		"_meta": map[string]any{"upload": map[string]any{
			"url": h.uploadBaseURL() + "/mcp/media-upload", "method": http.MethodPut,
			"headers":    map[string]string{"Authorization": "Upload " + token, "Content-Type": ticket.MimeType},
			"expires_at": expiry,
		}},
	}
}

func hashMCPMediaUploadTicket(token string) string {
	hash := sha256.Sum256([]byte("openpost/mcp/media-upload/v2\x00" + token))
	return hex.EncodeToString(hash[:])
}

func (h *MCPHandler) handleLocalMediaUpload(c echo.Context) error {
	if h.mediaHandler == nil {
		return c.JSON(http.StatusServiceUnavailable, map[string]string{fieldError: "media upload is not configured"})
	}
	rawToken, ok := strings.CutPrefix(c.Request().Header.Get(echo.HeaderAuthorization), "Upload ")
	if !ok || strings.TrimSpace(rawToken) == "" {
		return c.JSON(http.StatusUnauthorized, map[string]string{fieldError: "missing upload ticket"})
	}
	ctx := c.Request().Context()
	hash := hashMCPMediaUploadTicket(strings.TrimSpace(rawToken))
	var ticket models.MCPMediaUploadTicket
	err := h.db.NewSelect().Model(&ticket).ColumnExpr("mcp_media_upload_ticket.id, mcp_media_upload_ticket.user_id, mcp_media_upload_ticket.workspace_id, filename, mime_type, size, alt_text, a.authority AS authority").
		Join("JOIN mcp_media_upload_authorities AS a ON a.ticket_id = mcp_media_upload_ticket.id").
		Where("ticket_hash = ? AND consumed_at IS NULL AND expires_at > clock_timestamp()", hash).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return invalidUploadTicket(c)
	}
	if err != nil {
		return c.JSON(http.StatusInternalServerError, map[string]string{fieldError: "failed to validate upload ticket"})
	}
	actor, allowed, err := h.authorizeUploadTicket(ctx, ticket)
	if err != nil {
		return c.JSON(http.StatusInternalServerError, map[string]string{fieldError: "failed to validate upload ticket"})
	}
	if !allowed {
		return invalidUploadTicket(c)
	}
	if c.Request().ContentLength >= 0 && c.Request().ContentLength != ticket.Size {
		return c.JSON(http.StatusBadRequest, map[string]string{fieldError: "uploaded media size does not match declared size"})
	}
	var claimedAt time.Time
	err = h.db.NewUpdate().Model(&ticket).Set("consumed_at = clock_timestamp()").
		WherePK().Where("ticket_hash = ? AND consumed_at IS NULL AND expires_at > clock_timestamp()", hash).
		Returning("consumed_at").Scan(ctx, &claimedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return invalidUploadTicket(c)
	}
	if err != nil {
		return c.JSON(http.StatusInternalServerError, map[string]string{fieldError: "failed to consume upload ticket"})
	}
	uploadCtx := middleware.WithActor(ctx, actor)
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, ticket.Size+1)
	result, uploadErr := h.mediaHandler.processUploadStream(
		uploadCtx, ticket.WorkspaceID, ticket.Filename, ticket.MimeType, ticket.Size, c.Request().Body,
		mediaUploadBytesInput{AltText: ticket.AltText},
	)
	if uploadErr != nil {
		return h.uploadTicketFailure(c, ticket.ID, claimedAt, uploadErr)
	}
	return c.JSON(http.StatusCreated, result)
}

func (h *MCPHandler) uploadTicketFailure(c echo.Context, id string, claimedAt time.Time, err error) error {
	ctx := c.Request().Context()
	temporary := temporaryUploadError(err)
	if temporary == nil && ctx.Err() != nil {
		temporary = temporaryUploadError(ctx.Err())
	}
	if temporary == nil {
		return c.JSON(http.StatusBadRequest, map[string]string{fieldError: err.Error()})
	}
	// The stream and its cleanup have finished. Release only this claim, even
	// when the original request has timed out. The original expiry still applies.
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), mediaUploadCleanupTimeout)
	defer cancel()
	if _, err := h.db.NewUpdate().Model((*models.MCPMediaUploadTicket)(nil)).
		Set("consumed_at = NULL").Where("id = ? AND consumed_at = ? AND expires_at > clock_timestamp()", id, claimedAt).Exec(cleanup); err != nil {
		return c.JSON(http.StatusServiceUnavailable, map[string]string{fieldError: "Could not restore the upload ticket. Request a new one."})
	}
	return c.JSON(temporary.GetStatus(), map[string]string{fieldError: temporary.Error()})
}

func invalidUploadTicket(c echo.Context) error {
	return c.JSON(http.StatusUnauthorized, map[string]string{fieldError: "upload ticket is invalid, expired, or already used"})
}

// A migrated ticket without a live, matching credential cannot be used.
func (h *MCPHandler) authorizeUploadTicket(ctx context.Context, ticket models.MCPMediaUploadTicket) (workspaceaccess.ActorFacts, bool, error) {
	var authority workspaceaccess.StoredAuthority
	if json.Unmarshal(ticket.Authority, &authority) != nil || authority.UserID != ticket.UserID || authority.WorkspaceID != ticket.WorkspaceID {
		var empty workspaceaccess.ActorFacts
		return empty, false, nil
	}
	actor, decision, err := workspaceaccess.NewAuthorizer(h.db).Restore(ctx, authority, workspaceaccess.LevelEdit)
	return actor, decision.Allowed && mcpScopeAllowed(actor.Scope) && !mcpScopeIsReadOnly(actor.Scope), err
}
