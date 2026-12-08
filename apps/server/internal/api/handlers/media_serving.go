package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
)

func (h *MediaHandler) serveMedia(c echo.Context) error {
	mediaID := c.Param("id")

	// Strip file extension if present (e.g., "abc123.jpg" -> "abc123")
	// Media IDs in the database are UUIDs without extensions, but Threads
	// requires URLs with extensions for content-type detection.
	if dotIdx := strings.LastIndex(mediaID, "."); dotIdx > 0 {
		mediaID = mediaID[:dotIdx]
	}

	media := new(models.MediaAttachment)
	if err := h.db.NewSelect().Model(media).Where("id = ?", mediaID).Scan(c.Request().Context()); err != nil {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	}
	if err := h.authorizeMediaAccess(c, media); err != nil {
		return err
	}
	if !media.TrashedAt.IsZero() {
		return c.JSON(http.StatusGone, map[string]string{fieldError: "media was deleted"})
	}

	contentType := setMediaResponseHeaders(c.Response().Header(), media.MimeType, media.OriginalFilename)
	// Stored media never changes under its id, so its creation time is its modification time.
	return h.serveStoredObject(c, filepath.Base(media.FilePath), contentType, media.CreatedAt, "media file not found")
}

// serveStoredObject answers byte-range requests when the storage can seek.
// Browsers need ranges to seek, and Safari does not play video without them.
// The caller sets the content headers first.
func (h *MediaHandler) serveStoredObject(c echo.Context, key, contentType string, modified time.Time, missing string) error {
	ctx := c.Request().Context()
	if seekable, ok := h.storage.(mediastore.SeekableBlobStorage); ok {
		content, err := seekable.OpenSeeker(ctx, key)
		if err != nil {
			return storedObjectError(c, err, missing)
		}
		defer content.Close()
		http.ServeContent(c.Response(), c.Request(), "", modified, content)
		return nil
	}
	file, err := h.storage.Open(ctx, key)
	if err != nil {
		return storedObjectError(c, err, missing)
	}
	defer file.Close()
	return c.Stream(http.StatusOK, contentType, file)
}

// storedObjectError keeps 404 for objects that are gone. A store that fails or
// times out answers 500, so clients and caches do not record a permanent miss.
func storedObjectError(c echo.Context, err error, missing string) error {
	// The caller already labelled the response as the media; the error body is JSON.
	header := c.Response().Header()
	header.Del(echo.HeaderContentType)
	header.Del(echo.HeaderContentDisposition)
	if errors.Is(err, fs.ErrNotExist) {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: missing})
	}
	return echo.NewHTTPError(http.StatusInternalServerError, map[string]string{fieldError: "failed to read media file"}).SetInternal(err)
}

func (h *MediaHandler) serveThumbnailSize(c echo.Context) error {
	mediaID := c.Param("id")

	// Strip file extension if present (e.g., "abc123.jpg" -> "abc123")
	if dotIdx := strings.LastIndex(mediaID, "."); dotIdx > 0 {
		mediaID = mediaID[:dotIdx]
	}

	size := c.Param("size")
	if size == "" {
		size = "md"
	}

	media := new(models.MediaAttachment)
	if err := h.db.NewSelect().Model(media).Where("id = ?", mediaID).Scan(c.Request().Context()); err != nil {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	}
	if err := h.authorizeMediaAccess(c, media); err != nil {
		return err
	}
	if !media.TrashedAt.IsZero() && c.QueryParam("trash") != "1" {
		return c.JSON(http.StatusGone, map[string]string{fieldError: "media was deleted"})
	}

	var thumbs Thumbnails
	if media.ThumbnailsJSON != "" {
		_ = json.Unmarshal([]byte(media.ThumbnailsJSON), &thumbs)
	}

	var thumbFilename string
	switch size {
	case "sm":
		thumbFilename = thumbs.SM
	case "md":
		thumbFilename = thumbs.MD
	default:
		thumbFilename = thumbs.MD
	}

	if thumbFilename == "" {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: "thumbnail not found"})
	}

	contentType := thumbnailContentType(thumbFilename)
	setMediaResponseHeaders(c.Response().Header(), contentType, "")
	return h.serveStoredObject(c, thumbFilename, contentType, time.Time{}, "thumbnail file not found")
}

func (h *MediaHandler) serveVideoPoster(c echo.Context) error {
	mediaID := c.Param("id")
	if dotIdx := strings.LastIndex(mediaID, "."); dotIdx > 0 {
		mediaID = mediaID[:dotIdx]
	}
	media := new(models.MediaAttachment)
	if err := h.db.NewSelect().Model(media).Where("id = ?", mediaID).Scan(c.Request().Context()); err != nil {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	}
	if err := h.authorizeMediaAccess(c, media); err != nil {
		return err
	}
	if !media.TrashedAt.IsZero() && c.QueryParam("trash") != "1" {
		return c.JSON(http.StatusGone, map[string]string{fieldError: "media was deleted"})
	}
	if strings.TrimSpace(media.ThumbnailObjectKey) == "" {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: "video poster not found"})
	}
	setMediaResponseHeaders(c.Response().Header(), "image/jpeg", "")
	return h.serveStoredObject(c, media.ThumbnailObjectKey, "image/jpeg", time.Time{}, "video poster file not found")
}

func (h *MediaHandler) optionalMediaAuth() echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			authHeader := c.Request().Header.Get("Authorization")
			_, cookieErr := c.Cookie("openpost_session")
			if (authHeader != "" || cookieErr == nil) && h.authn != nil {
				return middleware.BearerMiddleware(h.authn)(next)(c)
			}
			if authHeader != "" && h.auth != nil {
				return middleware.JWTMiddleware(h.auth)(next)(c)
			}
			return next(c)
		}
	}
}

// mediaViewError turns the result of a media view check into the response the
// caller gets, or nil when the caller may view it. Media outside a review-only
// client's scope reads as missing rather than forbidden.
func mediaViewError(allowed bool, err error) error {
	switch {
	case errors.Is(err, errMediaOutsideReviewScope):
		return echo.NewHTTPError(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	case err != nil:
		return echo.NewHTTPError(http.StatusInternalServerError, map[string]string{fieldError: errValidateWorkspaceAccess})
	case !allowed:
		return echo.NewHTTPError(http.StatusForbidden, map[string]string{fieldError: errWorkspaceAccessDenied})
	default:
		return nil
	}
}

func (h *MediaHandler) authorizeMediaAccess(c echo.Context, media *models.MediaAttachment) error {
	if media == nil {
		return echo.NewHTTPError(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	}

	if userID, _ := c.Get(string(middleware.UserIDKey)).(string); userID != "" {
		allowed, err := h.userCanViewMedia(c.Request().Context(), media, userID)
		if denied := mediaViewError(allowed, err); denied != nil {
			return denied
		}
		setCredentialMediaCache(c)
		return nil
	}

	if token := c.QueryParam("token"); token != "" {
		principal, err := h.principalFromQueryToken(c.Request().Context(), token)
		if errors.Is(err, errMediaQueryTokenScope) {
			return echo.NewHTTPError(http.StatusForbidden, map[string]string{fieldError: "token is not authorized for media access"})
		}
		if err == nil && principal != nil {
			middleware.AttachPrincipal(c, principal)
			allowed, accessErr := h.userCanViewMedia(c.Request().Context(), media, principal.UserID)
			if denied := mediaViewError(allowed, accessErr); denied != nil {
				return denied
			}
			setCredentialMediaCache(c)
			return nil
		}
	}

	expiresAtUnix, _ := strconv.ParseInt(c.QueryParam("exp"), 10, 64)
	signature := c.QueryParam("sig")
	if signature == "" || h.signer == nil || !h.signer.Verify(media.ID, signature, expiresAtUnix) {
		return echo.NewHTTPError(http.StatusUnauthorized, map[string]string{fieldError: "authentication required"})
	}

	remainingSeconds := expiresAtUnix - time.Now().UTC().Unix()
	if remainingSeconds < 0 {
		remainingSeconds = 0
	}
	c.Response().Header().Set("Cache-Control", "public, max-age="+strconv.FormatInt(remainingSeconds, 10))
	return nil
}

var errMediaQueryTokenScope = errors.New("query token scope cannot access media")

func (h *MediaHandler) principalFromQueryToken(ctx context.Context, token string) (*middleware.Principal, error) {
	if h.authn != nil {
		principal, err := h.authn.AuthenticateBearer(ctx, token)
		if err != nil || principal == nil {
			return nil, err
		}
		if !middleware.PrincipalCanAccessREST(principal) {
			return nil, errMediaQueryTokenScope
		}
		return principal, nil
	}
	if h.auth != nil {
		claims, err := h.auth.ValidateToken(token)
		if err == nil && claims != nil {
			return &middleware.Principal{
				UserID: claims.UserID, Email: claims.Email, SessionID: claims.SessionID,
			}, nil
		}
		return nil, err
	}
	return nil, errors.New("media authentication is unavailable")
}

func setCredentialMediaCache(c echo.Context) {
	header := c.Response().Header()
	header.Set("Cache-Control", "private, max-age=86400")
	appendVaryHeaders(header, echo.HeaderAuthorization, echo.HeaderCookie)
}

func appendVaryHeaders(header http.Header, fields ...string) {
	existingValues := header.Values(echo.HeaderVary)
	capacity := len(existingValues) + len(fields)
	values := make([]string, 0, capacity)
	seen := make(map[string]struct{}, capacity)
	appendValue := func(value string) bool {
		value = strings.TrimSpace(value)
		if value == "" {
			return false
		}
		key := strings.ToLower(value)
		if _, ok := seen[key]; ok {
			return false
		}
		seen[key] = struct{}{}
		values = append(values, value)
		return value == "*"
	}

	for _, existing := range existingValues {
		for _, value := range strings.Split(existing, ",") {
			if appendValue(value) {
				header.Set(echo.HeaderVary, "*")
				return
			}
		}
	}
	for _, field := range fields {
		if appendValue(field) {
			header.Set(echo.HeaderVary, "*")
			return
		}
	}
	if len(values) > 0 {
		header.Set(echo.HeaderVary, strings.Join(values, ", "))
	}
}
