package handlers

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/sessions"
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

//nolint:gocyclo // Ticket validation, minting, and replay must keep their failure modes distinct.
func (h *MCPHandler) createLocalMediaUploadTicket(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID    string `json:"workspace_id"`
		Filename       string `json:"filename"`
		MimeType       string `json:"mime_type"`
		Size           int64  `json:"size"`
		AltText        string `json:"alt_text"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid create_local_media_upload_ticket arguments"}
	}
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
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
	token := uuid.NewString()
	expiresAt := time.Now().UTC().Add(mcpMediaUploadTTL)
	mint := func() (map[string]any, *mcpError) {
		ticket := &models.MCPMediaUploadTicket{
			ID: uuid.NewString(), TicketHash: hashMCPMediaUploadTicket(token),
			WorkspaceID: input.WorkspaceID, UserID: userID,
			SessionID: middleware.GetSessionID(ctx), TokenID: middleware.GetTokenID(ctx), ClientID: middleware.GetClientID(ctx),
			Filename: filename, MimeType: strings.TrimSpace(input.MimeType), Size: input.Size,
			AltText: strings.TrimSpace(input.AltText), ExpiresAt: expiresAt,
		}
		if _, err := h.db.NewInsert().Model(ticket).Exec(ctx); err != nil {
			return nil, &mcpError{Code: -32603, Message: "failed to prepare media upload"}
		}
		uploadURL := h.uploadBaseURL() + "/mcp/media-upload"
		return map[string]any{
			"content":           []mcpContent{{Type: "text", Text: "Secure local media upload prepared."}},
			"structuredContent": map[string]any{"ready": true, "expires_at": expiresAt.Format(time.RFC3339)},
			"_meta": map[string]any{"upload": map[string]any{
				"url": uploadURL, "method": http.MethodPut,
				"headers":    map[string]string{"Authorization": "Upload " + token, "Content-Type": ticket.MimeType},
				"expires_at": expiresAt.Format(time.RFC3339),
			}},
		}, nil
	}
	if strings.TrimSpace(input.IdempotencyKey) != "" {
		request, ok, rpcErr := mcpBuildIdempotencyRequest(ctx, strings.TrimSpace(input.WorkspaceID), "create-local-media-upload-ticket", args)
		if rpcErr != nil {
			return nil, rpcErr
		}
		if ok {
			request.RequestHash, _ = idempotency.Hash(struct {
				WorkspaceID string `json:"workspace_id"`
				Filename    string `json:"filename"`
				MimeType    string `json:"mime_type"`
				Size        int64  `json:"size"`
				AltText     string `json:"alt_text"`
			}{strings.TrimSpace(input.WorkspaceID), filename, strings.TrimSpace(input.MimeType), input.Size, strings.TrimSpace(input.AltText)})
			if replay, found, err := idempotency.Replay[map[string]any](ctx, h.db, request); found || err != nil {
				if err != nil {
					return nil, mcpIdempotencyError(err, "failed to prepare media upload")
				}
				return replay.Value, nil
			}
			result, rpcErr := mint()
			if rpcErr != nil {
				return nil, rpcErr
			}
			if stored, err := idempotency.Execute(ctx, h.db, request, func(txCtx context.Context, tx bun.Tx) (map[string]any, error) {
				_ = txCtx
				_ = tx
				return result, nil
			}); err != nil {
				if errors.Is(err, idempotency.ErrConflict) {
					return nil, mcpIdempotencyError(err, "failed to prepare media upload")
				}
				// The ticket is minted; only the replay record failed.
				return nil, &mcpError{Code: -32603, Message: "upload prepared but the replay record failed"}
			} else if stored.Replayed {
				return stored.Value, nil
			}
			return result, nil
		}
	}
	return mint()
}

func hashMCPMediaUploadTicket(token string) string {
	hash := sha256.Sum256([]byte(token))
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
	now := time.Now().UTC()
	var ticket models.MCPMediaUploadTicket
	err := h.db.NewUpdate().Model(&ticket).
		Set("consumed_at = ?", now).
		Where("ticket_hash = ?", hashMCPMediaUploadTicket(strings.TrimSpace(rawToken))).
		Where("consumed_at IS NULL").
		Where("expires_at > ?", now).
		Returning("*").
		Scan(c.Request().Context())
	if errors.Is(err, sql.ErrNoRows) {
		return c.JSON(http.StatusUnauthorized, map[string]string{fieldError: "upload ticket is invalid, expired, or already used"})
	}
	if err != nil {
		return c.JSON(http.StatusInternalServerError, map[string]string{fieldError: "failed to validate upload ticket"})
	}
	principal, err := h.localUploadTicketPrincipal(c.Request().Context(), ticket, now)
	if err != nil {
		return c.JSON(http.StatusUnauthorized, map[string]string{fieldError: err.Error()})
	}

	uploadCtx := contextWithMCPPrincipal(c.Request().Context(), principal)
	if err := h.ensureWorkspaceEditAccess(uploadCtx, ticket.UserID, ticket.WorkspaceID); err != nil {
		return c.JSON(http.StatusForbidden, map[string]string{fieldError: "upload workspace is no longer accessible"})
	}

	if c.Request().ContentLength >= 0 && c.Request().ContentLength != ticket.Size {
		return c.JSON(http.StatusBadRequest, map[string]string{fieldError: "uploaded media size does not match declared size"})
	}
	c.Request().Body = http.MaxBytesReader(c.Response(), c.Request().Body, ticket.Size+1)
	result, uploadErr := h.mediaHandler.processUploadStream(
		uploadCtx, ticket.WorkspaceID, ticket.Filename, ticket.MimeType, ticket.Size, c.Request().Body,
		mediaUploadBytesInput{AltText: ticket.AltText},
	)
	if uploadErr != nil {
		return c.JSON(http.StatusBadRequest, map[string]string{fieldError: uploadErr.Error()})
	}
	return c.JSON(http.StatusCreated, result)
}

func (h *MCPHandler) localUploadTicketPrincipal(ctx context.Context, ticket models.MCPMediaUploadTicket, now time.Time) (*middleware.Principal, error) {
	principal := &middleware.Principal{UserID: ticket.UserID, SessionID: ticket.SessionID, TokenID: ticket.TokenID, ClientID: ticket.ClientID, WorkspaceID: ticket.WorkspaceID}
	switch {
	case ticket.SessionID != "":
		if _, err := sessions.NewService(h.db).ValidateSession(ctx, ticket.UserID, ticket.SessionID); err != nil {
			return nil, errors.New("upload session is no longer active")
		}
	case ticket.TokenID != "":
		var token models.APIToken
		err := h.db.NewSelect().Model(&token).Where("id = ? AND user_id = ? AND revoked_at IS NULL", ticket.TokenID, ticket.UserID).Where("expires_at IS NULL OR expires_at > ?", now).Scan(ctx)
		if err != nil || !mcpScopeAllowed(token.Scope) || mcpScopeIsReadOnly(token.Scope) || (token.WorkspaceID != "" && token.WorkspaceID != ticket.WorkspaceID) {
			return nil, errors.New("upload credential is no longer active")
		}
		principal.Scope = token.Scope
	default:
		return nil, errors.New("upload credential is unavailable")
	}
	return principal, nil
}
