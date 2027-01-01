package handlers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/openpost/backend/internal/idempotency"
	"github.com/openpost/backend/internal/netguard"
	"github.com/uptrace/bun"
)

func (h *MCPHandler) uploadMediaFromURL(ctx context.Context, userID string, args map[string]any) (any, *mcpError) {
	var input struct {
		WorkspaceID    string `json:"workspace_id"`
		URL            string `json:"url"`
		Filename       string `json:"filename"`
		AltText        string `json:"alt_text"`
		IdempotencyKey string `json:"idempotency_key"`
	}
	if err := decodeMCPArguments(args, &input); err != nil {
		return nil, &mcpError{Code: -32602, Message: "invalid upload_media_from_url arguments"}
	}
	input.WorkspaceID = strings.TrimSpace(input.WorkspaceID)
	if rpcErr := h.ensureWorkspaceEditAccess(ctx, userID, input.WorkspaceID); rpcErr != nil {
		return nil, rpcErr
	}
	if h.mediaStorage == nil {
		return nil, &mcpError{Code: -32603, Message: "media storage is not configured"}
	}
	if strings.TrimSpace(input.IdempotencyKey) != "" {
		request, ok, rpcErr := mcpBuildIdempotencyRequest(ctx, strings.TrimSpace(input.WorkspaceID), "upload-media-from-url", args)
		if rpcErr != nil {
			return nil, rpcErr
		}
		if ok {
			request.RequestHash, _ = idempotency.Hash(struct {
				WorkspaceID string `json:"workspace_id"`
				URL         string `json:"url"`
				Filename    string `json:"filename"`
				AltText     string `json:"alt_text"`
			}{strings.TrimSpace(input.WorkspaceID), strings.TrimSpace(input.URL), strings.TrimSpace(input.Filename), strings.TrimSpace(input.AltText)})
			if replay, found, err := idempotency.Replay[mcpMedia](ctx, h.db, request); found || err != nil {
				if err != nil {
					return nil, mcpIdempotencyError(err, "failed to upload media")
				}
				return map[string]any{
					"content":           []mcpContent{{Type: "text", Text: "Media uploaded: " + replay.Value.ID}},
					"structuredContent": map[string]any{"media": replay.Value},
				}, nil
			}
			media, rpcErr := h.fetchAndStoreRemoteMedia(ctx, input.WorkspaceID, input.URL, input.Filename, input.AltText)
			if rpcErr != nil {
				return nil, rpcErr
			}
			request.ResourceID = media.ID
			if result, err := idempotency.Execute(ctx, h.db, request, func(txCtx context.Context, tx bun.Tx) (mcpMedia, error) {
				_ = txCtx
				_ = tx
				return media, nil
			}); err != nil {
				if errors.Is(err, idempotency.ErrConflict) {
					return nil, mcpIdempotencyError(err, "failed to upload media")
				}
				return nil, &mcpError{Code: -32603, Message: "media uploaded but the replay record failed"}
			} else if result.Replayed {
				media = result.Value
			}
			return map[string]any{
				"content":           []mcpContent{{Type: "text", Text: "Media uploaded: " + media.ID}},
				"structuredContent": map[string]any{"media": media},
			}, nil
		}
	}

	media, rpcErr := h.fetchAndStoreRemoteMedia(ctx, input.WorkspaceID, input.URL, input.Filename, input.AltText)
	if rpcErr != nil {
		return nil, rpcErr
	}
	return map[string]any{
		"content": []mcpContent{{
			Type: "text",
			Text: "Media uploaded: " + media.ID,
		}},
		"structuredContent": map[string]any{
			"media": media,
		},
	}, nil
}

func (h *MCPHandler) fetchAndStoreRemoteMedia(ctx context.Context, workspaceID, rawURL, filename, altText string) (mcpMedia, *mcpError) {
	remote, filename, declaredMimeType, content, rpcErr := h.fetchRemoteMedia(ctx, rawURL, filename)
	if rpcErr != nil {
		return mcpMedia{}, rpcErr
	}
	media, rpcErr := h.storeMCPMediaBytes(ctx, mediaUploadBytesInput{
		WorkspaceID: workspaceID, Filename: filename, DeclaredMimeType: declaredMimeType,
		Size: int64(len(content)), Content: content, AltText: altText,
	})
	media.SourceURL = remote.String()
	return media, rpcErr
}

func (h *MCPHandler) fetchRemoteMedia(ctx context.Context, rawURL, requestedFilename string) (*url.URL, string, string, []byte, *mcpError) {
	remote, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || remote == nil || remote.Host == "" {
		return nil, "", "", nil, &mcpError{Code: -32602, Message: "url must be an absolute http(s) URL"}
	}
	if rpcErr := validateMediaURL(ctx, remote); rpcErr != nil {
		return nil, "", "", nil, rpcErr
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, remote.String(), nil)
	if err != nil {
		return nil, "", "", nil, &mcpError{Code: -32602, Message: "invalid url"}
	}
	req.Header.Set("User-Agent", "openpost-mcp-media/"+h.serverVersion)
	resp, err := remoteMediaHTTPClient().Do(req)
	if err != nil {
		return nil, "", "", nil, &mcpError{Code: -32602, Message: "failed to fetch media url"}
	}
	defer func() { _ = resp.Body.Close() }()
	finalURL, content, rpcErr := readRemoteMediaResponse(ctx, resp)
	if rpcErr != nil {
		return nil, "", "", nil, rpcErr
	}

	filename := remoteMediaFilename(requestedFilename, finalURL)
	return finalURL, filename, resp.Header.Get("Content-Type"), content, nil
}

func readRemoteMediaResponse(ctx context.Context, resp *http.Response) (*url.URL, []byte, *mcpError) {
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, nil, &mcpError{Code: -32602, Message: fmt.Sprintf("media url returned HTTP %d", resp.StatusCode)}
	}
	finalURL := resp.Request.URL
	if rpcErr := validateMediaURL(ctx, finalURL); rpcErr != nil {
		return nil, nil, rpcErr
	}
	content, err := io.ReadAll(io.LimitReader(resp.Body, maxRemoteMediaBytes+1))
	if err != nil {
		return nil, nil, &mcpError{Code: -32603, Message: "failed to read remote media"}
	}
	if len(content) == 0 {
		return nil, nil, &mcpError{Code: -32602, Message: "remote media is empty"}
	}
	if len(content) > maxRemoteMediaBytes {
		return nil, nil, &mcpError{Code: -32602, Message: "The file is larger than 50 MB. Upload a smaller file."}
	}
	return finalURL, content, nil
}

func remoteMediaFilename(requestedFilename string, finalURL *url.URL) string {
	filename := cleanRemoteMediaFilename(requestedFilename)
	if filename == "" {
		filename = cleanRemoteMediaFilename(path.Base(finalURL.Path))
	}
	if filename == "" || filename == "." || filename == "/" {
		filename = "remote-media"
	}
	return filename
}

func remoteMediaHTTPClient() *http.Client {
	client := netguard.NewHTTPClient(30*time.Second, mediaURLPolicy())
	validateRedirect := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) > 10 {
			return netguard.ErrTooManyRedirects
		}
		return validateRedirect(req, via)
	}
	return client
}

func validateMediaURL(ctx context.Context, remote *url.URL) *mcpError {
	if err := netguard.ValidateURL(ctx, remote, mediaURLPolicy()); err != nil {
		return &mcpError{Code: -32602, Message: err.Error()}
	}
	return nil
}

func mediaURLPolicy() netguard.URLPolicy {
	return netguard.URLPolicy{
		Label:            "url",
		AllowedSchemes:   []string{"http", "https"},
		AllowCustomPorts: true,
	}
}

func cleanRemoteMediaFilename(filename string) string {
	filename = strings.TrimSpace(filename)
	filename = strings.Trim(filename, `/\`)
	if filename == "" || filename == "." {
		return ""
	}
	filename = path.Base(filename)
	filename = strings.ReplaceAll(filename, "\x00", "")
	return filename
}
