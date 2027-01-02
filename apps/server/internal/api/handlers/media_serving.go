package handlers

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/reviewlinks"
)

const errMediaFileNotFound = "media file not found"

func (h *MediaHandler) mediaFileHandler(allowTrashPreview bool, serve func(echo.Context, *models.MediaAttachment) error) echo.HandlerFunc {
	return func(c echo.Context) error {
		mediaID := c.Param("id")
		// Threads needs an extension on the URL, but it isn't part of the stored ID.
		if dot := strings.LastIndex(mediaID, "."); dot > 0 {
			mediaID = mediaID[:dot]
		}
		var media models.MediaAttachment
		if err := h.db.NewSelect().Model(&media).Where("id = ?", mediaID).Scan(c.Request().Context()); errors.Is(err, sql.ErrNoRows) {
			return c.JSON(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
		} else if err != nil {
			return mediaReadFailed(err)
		}
		if err := h.authorizeMediaAccess(c, &media); err != nil {
			return err
		}
		if !media.TrashedAt.IsZero() && (!allowTrashPreview || c.QueryParam("trash") != "1") {
			return c.JSON(http.StatusGone, map[string]string{fieldError: "media was deleted"})
		}
		return serve(c, &media)
	}
}

func (h *MediaHandler) serveMedia(c echo.Context, media *models.MediaAttachment) error {
	contentType := setMediaResponseHeaders(c.Response().Header(), media.MimeType, media.OriginalFilename)
	key, err := mediastore.ReadableKey(*media)
	if err != nil {
		return storedObjectError(c, err, errMediaFileNotFound)
	}
	if redirected, err := h.redirectToStoredObject(c, key, contentType); redirected || err != nil {
		return err
	}
	// Stored media never changes under its id, so its creation time is its modification time.
	return h.serveStoredObject(c, key, contentType, media.CreatedAt, errMediaFileNotFound)
}

// serveReviewLinkMedia reads one file for the holder of a review link. It
// ignores every other credential, checks the link on each request, and streams
// rather than redirecting, so stopping a link stops its media at once.
func (h *MediaHandler) serveReviewLinkMedia(c echo.Context) error {
	ctx := c.Request().Context()
	header := c.Response().Header()
	header.Set("Cache-Control", "private, no-store")
	header.Set("Referrer-Policy", "no-referrer")
	header.Set("X-Robots-Tag", "noindex")
	missing := func() error {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: errMediaNotFound})
	}
	var media models.MediaAttachment
	if err := h.db.NewSelect().Model(&media).Where("id = ?", c.Param("id")).Scan(ctx); errors.Is(err, sql.ErrNoRows) {
		return missing()
	} else if err != nil {
		return mediaReadFailed(err)
	}
	expires, _ := strconv.ParseInt(c.QueryParam("exp"), 10, 64)
	visible, err := reviewlinks.MediaVisible(ctx, h.db, h.signer, c.Param("link"), &media, c.QueryParam("sig"), expires)
	if err != nil {
		return mediaReadFailed(err)
	}
	key, unfinished := mediastore.ReadableKey(media)
	if !visible || !media.TrashedAt.IsZero() || unfinished != nil {
		return missing()
	}
	// The file's own name is the team's, and can say more than the post does.
	contentType := setMediaResponseHeaders(header, media.MimeType, "file"+filepath.Ext(key))
	return h.serveStoredObject(c, key, contentType, media.CreatedAt, errMediaFileNotFound)
}

// redirectToStoredObject sends an authorized browser read of an original to a
// short-lived presigned store URL, so audio and video do not stream through the
// app server. It runs after authorization and reports whether it answered.
//
// Only reads that follow a cross-origin redirect safely qualify: navigations
// and no-cors <video>/<audio> loads. Script fetches, crossorigin elements and
// fonts use CORS and would need bucket CORS; images can be drawn into canvases
// that a cross-origin response would taint. Requests with an Authorization
// header stay streamed, because a client that forwards it to the store makes
// S3 reject the request. Attachments stay streamed, because stores such as R2
// do not document the response-header overrides that would force a download.
func (h *MediaHandler) redirectToStoredObject(c echo.Context, key, contentType string) (bool, error) {
	presigner, ok := h.storage.(mediastore.PresignedReadStorage)
	if !ok {
		return false, nil
	}
	request := c.Request()
	header := c.Response().Header()
	appendVaryHeaders(header, "Sec-Fetch-Mode", "Sec-Fetch-Dest")
	if !redirectableMediaRead(request) || header.Get(echo.HeaderContentDisposition) != "" {
		return false, nil
	}
	location, err := presigner.PresignRead(request.Context(), mediastore.PresignedReadInput{Key: key, ContentType: contentType})
	if err != nil {
		// The presigned URL carries credentials; the error does not.
		log.Printf("presign media read failed, streaming instead: %v", err)
		return false, nil
	}
	for _, name := range []string{echo.HeaderContentType, "Content-Security-Policy", "X-Content-Type-Options"} {
		header.Del(name)
	}
	// The URL is a bearer credential for its lifetime. Shared caches must not
	// keep it, and the store does not need the app page as a referrer.
	header.Set("Cache-Control", "private, no-store")
	header.Set("Referrer-Policy", "no-referrer")
	return true, c.Redirect(http.StatusFound, location)
}

func redirectableMediaRead(request *http.Request) bool {
	if request.Method != http.MethodGet || request.Header.Get(echo.HeaderAuthorization) != "" {
		return false
	}
	switch request.Header.Get("Sec-Fetch-Mode") {
	case "navigate":
		return true
	case "no-cors":
		destination := request.Header.Get("Sec-Fetch-Dest")
		return destination == "video" || destination == "audio"
	default:
		return false
	}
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
	if c.Request().Method == http.MethodHead {
		return c.NoContent(http.StatusOK)
	}
	return c.Stream(http.StatusOK, contentType, file)
}

func mediaReadFailed(err error) error {
	return echo.NewHTTPError(http.StatusInternalServerError, map[string]string{fieldError: "failed to read media file"}).SetInternal(err)
}

// storedObjectError keeps 404 for objects that are gone. Storage that does not
// answer is told apart from that, so nobody takes a file for lost.
func storedObjectError(c echo.Context, err error, missing string) error {
	// The caller already labelled the response as the media and let it be kept.
	header := c.Response().Header()
	header.Del(echo.HeaderContentType)
	header.Del(echo.HeaderContentDisposition)
	header.Set("Cache-Control", "private, no-store")
	if errors.Is(err, fs.ErrNotExist) {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: missing})
	}
	if _, outside := deliveryfailure.Outside(err); outside {
		log.Printf("the file storage did not return a media file: %v", err)
		return c.JSON(statusOutside, map[string]string{fieldError: "OpenPost could not open this file because its file storage did not answer. Try again in a few minutes."})
	}
	return mediaReadFailed(err)
}

func (h *MediaHandler) serveThumbnailSize(c echo.Context, media *models.MediaAttachment) error {
	var thumbs Thumbnails
	if media.ThumbnailsJSON != "" {
		_ = json.Unmarshal([]byte(media.ThumbnailsJSON), &thumbs)
	}

	thumbFilename := thumbs.MD
	if c.Param("size") == "sm" {
		thumbFilename = thumbs.SM
	}
	if thumbFilename == "" {
		return c.JSON(http.StatusNotFound, map[string]string{fieldError: "thumbnail not found"})
	}

	contentType := thumbnailContentType(thumbFilename)
	setMediaResponseHeaders(c.Response().Header(), contentType, "")
	return h.serveStoredObject(c, thumbFilename, contentType, time.Time{}, "thumbnail file not found")
}

func (h *MediaHandler) serveVideoPoster(c echo.Context, media *models.MediaAttachment) error {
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
