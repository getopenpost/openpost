package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/andybalholm/brotli"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/operational/logging"
	"github.com/openpost/backend/internal/publicprofiles"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/usernames"
	"github.com/uptrace/bun"
)

func registerSpaRoutesFromFS(
	e *echo.Echo,
	webFS fs.FS,
	db *bun.DB,
	publicURL string,
	managedEdition bool,
	publicProfilesEnabled bool,
	recentPages fs.FS,
) {
	// Keep package tests independent of generated frontend output while still
	// failing immediately when the application starts without frontend assets.
	data, err := fs.ReadFile(webFS, "index.html")
	if err != nil || len(data) == 0 {
		panic("openpost: frontend is missing or empty (apps/server/cmd/openpost/public/index.html). " +
			"Run the frontend build first: `bun run build -- frontend`.")
	}
	routes, err := loadSpaRouteManifest(webFS)
	if err != nil {
		panic("openpost: frontend application route manifest is missing or invalid. " +
			"Run the frontend build first: `bun run build -- frontend`: " + err.Error())
	}
	registerSpaRoutesWithProfileMetadataAndMatcher(e, webFS, db, publicURL, managedEdition, publicProfilesEnabled, routes, recentPages)
}

const spaRouteManifestPath = "app-routes.json"

var spaRouteParameterPattern = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*(?:=[A-Za-z_][A-Za-z0-9_]*)?$`)

type spaRouteManifest struct {
	SchemaVersion int      `json:"schema_version"`
	Routes        []string `json:"routes"`
}

type spaRouteMatcher struct {
	routes []string
}

func loadSpaRouteManifest(webFS fs.FS) (spaRouteMatcher, error) {
	data, err := fs.ReadFile(webFS, spaRouteManifestPath)
	if err != nil {
		return spaRouteMatcher{}, fmt.Errorf("read %s: %w", spaRouteManifestPath, err)
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var manifest spaRouteManifest
	if err := decoder.Decode(&manifest); err != nil {
		return spaRouteMatcher{}, fmt.Errorf("decode %s: %w", spaRouteManifestPath, err)
	}
	if err := ensureJSONEnd(decoder); err != nil {
		return spaRouteMatcher{}, fmt.Errorf("decode %s: %w", spaRouteManifestPath, err)
	}
	if manifest.SchemaVersion != 1 {
		return spaRouteMatcher{}, fmt.Errorf("unsupported schema_version %d", manifest.SchemaVersion)
	}
	if len(manifest.Routes) == 0 {
		return spaRouteMatcher{}, errors.New("route manifest is empty")
	}
	for index, route := range manifest.Routes {
		if err := validateSpaRouteTemplate(route); err != nil {
			return spaRouteMatcher{}, fmt.Errorf("route %q: %w", route, err)
		}
		if index > 0 && manifest.Routes[index-1] >= route {
			return spaRouteMatcher{}, errors.New("routes must be sorted and unique")
		}
	}
	return spaRouteMatcher{routes: manifest.Routes}, nil
}

func ensureJSONEnd(decoder *json.Decoder) error {
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		if err == nil {
			return errors.New("manifest must contain one JSON document")
		}
		return err
	}
	return nil
}

func validateSpaRouteTemplate(route string) error {
	if route == "" || !strings.HasPrefix(route, "/") || path.Clean(route) != route {
		return errors.New("path must be an absolute canonical route")
	}
	segments := splitRoutePath(route)
	for index, segment := range segments {
		if isRestRouteSegment(segment) {
			if index != len(segments)-1 {
				return errors.New("rest parameters must be valid final segments")
			}
			continue
		}
		if strings.ContainsAny(segment, "[]") && !isDynamicRouteSegment(segment) && !isOptionalRouteSegment(segment) {
			return errors.New("parameter segment has invalid brackets")
		}
	}
	return nil
}

func (matcher spaRouteMatcher) matches(requestPath string) bool {
	actual := splitRoutePath(path.Clean("/" + strings.TrimPrefix(requestPath, "/")))
	for _, route := range matcher.routes {
		if routeSegmentsMatch(splitRoutePath(route), actual) {
			return true
		}
	}
	return false
}

func splitRoutePath(route string) []string {
	trimmed := strings.Trim(route, "/")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "/")
}

func routeSegmentsMatch(template, actual []string) bool {
	if len(template) == 0 {
		return len(actual) == 0
	}
	segment := template[0]
	if isRestRouteSegment(segment) {
		return len(template) == 1
	}
	if isOptionalRouteSegment(segment) {
		if routeSegmentsMatch(template[1:], actual) {
			return true
		}
		return len(actual) > 0 && routeSegmentsMatch(template[1:], actual[1:])
	}
	if len(actual) == 0 {
		return false
	}
	if segment != actual[0] && !isDynamicRouteSegment(segment) {
		return false
	}
	return routeSegmentsMatch(template[1:], actual[1:])
}

func isDynamicRouteSegment(segment string) bool {
	return len(segment) > 2 && strings.HasPrefix(segment, "[") && strings.HasSuffix(segment, "]") &&
		!strings.HasPrefix(segment, "[[") && !strings.HasPrefix(segment, "[...") &&
		spaRouteParameterPattern.MatchString(segment[1:len(segment)-1])
}

func isOptionalRouteSegment(segment string) bool {
	return len(segment) > 4 && strings.HasPrefix(segment, "[[") && strings.HasSuffix(segment, "]]") &&
		!strings.HasPrefix(segment, "[[...") &&
		spaRouteParameterPattern.MatchString(segment[2:len(segment)-2])
}

func isRestRouteSegment(segment string) bool {
	return (len(segment) > 5 && strings.HasPrefix(segment, "[...") && strings.HasSuffix(segment, "]") &&
		spaRouteParameterPattern.MatchString(segment[4:len(segment)-1])) ||
		(len(segment) > 7 && strings.HasPrefix(segment, "[[...") && strings.HasSuffix(segment, "]]") &&
			spaRouteParameterPattern.MatchString(segment[5:len(segment)-2]))
}

type publicProfilePageMetadata struct {
	Username    string
	DisplayName string
	AvatarURL   string
}

// pageSecurityPolicy keeps injected markup from redirecting the page's own
// relative addresses, loading plug-ins or framing the app from another site. It
// does not limit scripts yet.
const pageSecurityPolicy = "base-uri 'self'; object-src 'none'; frame-ancestors 'self'"

func writeHTMLResponse(c echo.Context, data []byte, managedEdition bool) error {
	return writeHTMLStatusResponse(c, data, managedEdition, http.StatusOK, false)
}

func writeHTMLStatusResponse(c echo.Context, data []byte, managedEdition bool, status int, indexable bool) error {
	if managedEdition {
		data = renderManagedEditionMetadata(data, normalizedRequestPath(c.Request().URL))
	}
	// The frontend artifact is built before tagging. Use the version of the
	// serving binary so cached pages never announce a different release.
	data = bytes.Replace(data, []byte("<head>"), []byte(`<head><meta name="openpost-version" content="`+html.EscapeString(version)+`">`), 1)
	data, contentEncoding, err := compressHTML(data, c.Request().Header.Get("Accept-Encoding"))
	if err != nil {
		return echo.NewHTTPError(http.StatusInternalServerError, "failed to compress application HTML")
	}
	responseHeaders := c.Response().Header()
	responseHeaders.Set("Content-Type", "text/html")
	responseHeaders.Set("Content-Security-Policy", pageSecurityPolicy)
	// Reset and invitation links carry their token in the address, so other
	// sites only ever see where a visitor came from, not the page.
	responseHeaders.Set("Referrer-Policy", "strict-origin-when-cross-origin")
	responseHeaders.Set("Content-Length", strconv.Itoa(len(data)))
	responseHeaders.Set("Cache-Control", "no-cache, no-store, must-revalidate")
	responseHeaders.Set("Pragma", "no-cache")
	responseHeaders.Set("Expires", "0")
	addVaryHeader(responseHeaders, "Accept-Encoding")
	if contentEncoding != "" {
		responseHeaders.Set("Content-Encoding", contentEncoding)
	}
	if !indexable {
		responseHeaders.Set("X-Robots-Tag", "noindex, nofollow")
	}
	if c.Request().Method == http.MethodHead {
		return c.NoContent(status)
	}
	c.Response().WriteHeader(status)
	_, err = c.Response().Write(data)
	return err
}

func compressHTML(data []byte, acceptEncoding string) ([]byte, string, error) {
	encoding := ""
	quality := 0.0
	for _, candidate := range []string{"br", "gzip"} {
		candidateQuality := contentEncodingQuality(acceptEncoding, candidate)
		if candidateQuality > quality {
			encoding = candidate
			quality = candidateQuality
		}
	}
	if encoding == "" {
		return data, "", nil
	}

	var compressed bytes.Buffer
	var writer io.WriteCloser
	if encoding == "br" {
		writer = brotli.NewWriter(&compressed)
	} else {
		writer = gzip.NewWriter(&compressed)
	}
	if _, err := writer.Write(data); err != nil {
		return nil, "", err
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return compressed.Bytes(), encoding, nil
}

func registerSpaRoutesWithProfileMetadataAndMatcher(
	e *echo.Echo,
	webFS fs.FS,
	db *bun.DB,
	publicURL string,
	managedEdition bool,
	publicProfilesEnabled bool,
	routes spaRouteMatcher,
	recentPages fs.FS,
) {
	writeHTML := func(c echo.Context, data []byte, status int, indexable bool) error {
		return writeHTMLStatusResponse(c, data, managedEdition, status, indexable)
	}

	publicProfileHandler := func(c echo.Context) error {
		indexData, _ := fs.ReadFile(webFS, "index.html")
		if !publicProfilesEnabled {
			return writeHTML(c, renderPublicProfileHTML(indexData, nil, publicURL), http.StatusNotFound, false)
		}
		metadata, found, err := loadPublicProfilePageMetadata(c.Request().Context(), db, c.Param("username"))
		if err != nil {
			return writeHTML(c, renderPublicProfileHTML(indexData, nil, publicURL), http.StatusServiceUnavailable, false)
		}
		if !found {
			return writeHTML(c, renderPublicProfileHTML(indexData, nil, publicURL), http.StatusNotFound, false)
		}
		return writeHTML(c, renderPublicProfileHTML(indexData, &metadata, publicURL), http.StatusOK, true)
	}
	e.Match([]string{http.MethodGet, http.MethodHead}, "/u/:username", publicProfileHandler)

	handler := spaRequestHandler{
		webFS:          webFS,
		publicURL:      publicURL,
		managedEdition: managedEdition,
		routes:         routes,
		recentPages:    recentPages,
	}
	e.Match([]string{http.MethodGet, http.MethodHead}, "/*", handler.serve)
}

type spaRequestHandler struct {
	webFS          fs.FS
	publicURL      string
	managedEdition bool
	routes         spaRouteMatcher
	// recentPages holds page code from earlier versions, nil when not kept.
	recentPages fs.FS
}

func (h spaRequestHandler) serve(c echo.Context) error {
	reqPath := normalizedRequestPath(c.Request().URL)
	if reqPath == "/api" || strings.HasPrefix(reqPath, "/api/") {
		return echo.NewHTTPError(http.StatusNotFound, "API not found")
	}

	relPath := strings.TrimPrefix(path.Clean(reqPath), "/")
	if relPath == "." {
		relPath = ""
	}
	if relPath == "" {
		indexData, _ := fs.ReadFile(h.webFS, "index.html")
		return writeHTMLStatusResponse(c, indexData, h.managedEdition, http.StatusOK, h.managedEdition)
	}
	if path.Ext(relPath) == ".html" {
		if data, err := fs.ReadFile(h.webFS, relPath); err == nil {
			return h.writeHTML(c, data)
		}
	}
	return h.servePath(c, reqPath, relPath)
}

func (h spaRequestHandler) servePath(c echo.Context, reqPath, relPath string) error {
	htmlFile := relPath + ".html"
	if _, err := fs.Stat(h.webFS, htmlFile); err == nil {
		data, _ := fs.ReadFile(h.webFS, htmlFile)
		return h.writeHTML(c, data)
	}

	info, err := fs.Stat(h.webFS, relPath)
	if err == nil {
		return h.serveExistingPath(c, reqPath, relPath, info)
	}
	if os.IsNotExist(err) {
		if h.recentPages != nil && isPageCode(relPath) {
			if info, err := fs.Stat(h.recentPages, relPath); err == nil && !info.IsDir() {
				return serveStaticAsset(c, h.recentPages, relPath, info)
			}
		}
		return h.writeFallback(c, reqPath)
	}
	return echo.NewHTTPError(http.StatusInternalServerError).SetInternal(err)
}

func (h spaRequestHandler) serveExistingPath(
	c echo.Context,
	reqPath string,
	relPath string,
	info fs.FileInfo,
) error {
	if !info.IsDir() {
		return serveStaticAsset(c, h.webFS, relPath, info)
	}
	indexPath := relPath + "/index.html"
	if _, err := fs.Stat(h.webFS, indexPath); err == nil {
		indexData, _ := fs.ReadFile(h.webFS, indexPath)
		return h.writeHTML(c, indexData)
	}
	return h.writeFallback(c, reqPath)
}

func (h spaRequestHandler) writeHTML(c echo.Context, data []byte) error {
	return writeHTMLResponse(c, data, h.managedEdition)
}

func (h spaRequestHandler) writeFallback(c echo.Context, requestPath string) error {
	indexData, _ := fs.ReadFile(h.webFS, "index.html")
	status := http.StatusNotFound
	if h.routes.matches(requestPath) {
		status = http.StatusOK
	}
	return writeHTMLStatusResponse(c, indexData, h.managedEdition, status, false)
}

func normalizedRequestPath(requestURL *url.URL) string {
	if requestURL.Path == "" {
		return "/"
	}
	return requestURL.Path
}

const managedEditionReviewMetadata = `<title data-openpost-review-fallback>OpenPost - content publishing workspace</title>
		<meta data-openpost-review-fallback name="description" content="Create, adapt, schedule, publish, and review social content from one OpenPost workspace.">
		<link data-openpost-review-fallback rel="canonical" href="https://app.openpo.st/">`

// managedEditionReviewPlanIDs mirrors the catalogue display order
// (canonicalPlanOrder in the generated billing catalogue, hostedPlanIDs in
// @openpost/plan-catalog). Plan names, prices, the trial CTA link, and the
// purchase-terms sentence are read from the generated catalogue at render
// time, so changing packages/plan-catalog/src/catalog.json and regenerating
// updates this fallback with no manual edit.
var managedEditionReviewPlanIDs = []string{"founder", "team", "agency"}

const managedEditionReviewFallbackHead = `<main data-openpost-review-fallback style="box-sizing:border-box;max-width:42rem;margin:0 auto;padding:4rem 1.5rem;font:16px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas">
		<h1 style="font-size:2rem;line-height:1.2">Your content operation, together in one workspace.</h1>
		<p>Create one source, adapt it for each social platform, schedule every destination, and review publishing results from one OpenPost workspace.</p>`

const managedEditionReviewFallbackTail = `		<nav aria-label="OpenPost product and policies">
			<a href="https://openpo.st/pricing">Compare plans</a>
			<span aria-hidden="true"> · </span>
			<a href="https://openpo.st/terms">Terms of service</a>
			<span aria-hidden="true"> · </span>
			<a href="https://openpo.st/privacy">Privacy policy</a>
			<span aria-hidden="true"> · </span>
			<a href="https://openpo.st/refunds">Refund policy</a>
		</nav>
	</main>
	<script data-openpost-review-fallback>
		document.querySelectorAll('[data-openpost-review-fallback]').forEach((element) => element.remove());
	</script>`

func managedEditionReviewFallback() string {
	var fallback strings.Builder
	fallback.WriteString(managedEditionReviewFallbackHead)
	writeManagedEditionReviewTrialCTA(&fallback)
	writeManagedEditionReviewPlans(&fallback)
	writeManagedEditionReviewPurchaseTerms(&fallback)
	fallback.WriteString("\n")
	fallback.WriteString(managedEditionReviewFallbackTail)
	return fallback.String()
}

func writeManagedEditionReviewTrialCTA(fallback *strings.Builder) {
	for _, planID := range managedEditionReviewPlanIDs {
		if _, ok := billing.GetPlanConfig(planID); !ok {
			continue
		}
		fallback.WriteString("\n\t\t<p><a href=\"/register?plan=")
		fallback.WriteString(url.QueryEscape(planID))
		fallback.WriteString("&amp;billing_period=monthly\">Start ")
		fallback.WriteString(strconv.Itoa(billing.PlanCatalogTrialDays))
		fallback.WriteString("-day trial</a> · <a href=\"/login\">Sign in</a></p>")
		return
	}
	fallback.WriteString("\n\t\t<p><a href=\"/login\">Sign in</a></p>")
}

func writeManagedEditionReviewPlans(fallback *strings.Builder) {
	fallback.WriteString("\n\t\t<h2>Hosted plans</h2>\n\t\t<ul>")
	for _, planID := range managedEditionReviewPlanIDs {
		plan, ok := billing.GetPlanConfig(planID)
		if !ok {
			continue
		}
		fallback.WriteString("\n\t\t\t<li>")
		fallback.WriteString(html.EscapeString(plan.Name))
		fallback.WriteString(": $")
		fallback.WriteString(strconv.Itoa(plan.MonthlyPriceUSD))
		fallback.WriteString("/month</li>")
	}
	fallback.WriteString("\n\t\t</ul>")
}

func writeManagedEditionReviewPurchaseTerms(fallback *strings.Builder) {
	fallback.WriteString("\n\t\t<p>Every plan starts with a ")
	fallback.WriteString(strconv.Itoa(billing.PlanCatalogTrialDays))
	fallback.WriteString("-day free trial. ")
	if billing.PlanCatalogCardRequired {
		fallback.WriteString("A card is required.")
	} else {
		fallback.WriteString("No card is required.")
	}
	fallback.WriteString(" Cancel before the first charge.</p>")
}

func renderManagedEditionMetadata(indexData []byte, requestPath string) []byte {
	htmlDocument := string(indexData)
	if !strings.Contains(htmlDocument, "<head>") || strings.Contains(htmlDocument, `name="openpost-edition"`) {
		return indexData
	}
	htmlDocument = strings.Replace(
		htmlDocument,
		"<head>",
		`<head>
		<meta name="openpost-edition" content="cloud">`,
		1,
	)
	if requestPath != "/" && requestPath != "/login" && requestPath != "/checkout" {
		return []byte(htmlDocument)
	}
	if requestPath == "/" {
		htmlDocument = strings.Replace(htmlDocument, "</head>", managedEditionReviewMetadata+"\n\t</head>", 1)
	}
	if !strings.Contains(htmlDocument, "</body>") {
		return []byte(htmlDocument)
	}
	return []byte(strings.Replace(htmlDocument, "</body>", managedEditionReviewFallback()+"\n</body>", 1))
}

func loadPublicProfilePageMetadata(ctx context.Context, db *bun.DB, requestedUsername string) (publicProfilePageMetadata, bool, error) {
	if db == nil {
		return publicProfilePageMetadata{}, false, nil
	}
	username := usernames.Normalize(requestedUsername)
	if usernames.Validate(username) != nil {
		return publicProfilePageMetadata{}, false, nil
	}
	var user models.User
	if err := db.NewSelect().Model(&user).
		Column("username", "display_name", "avatar_url", "public_profile_visibility_json").
		Where("username = ?", username).
		Where("public_profile_enabled = ?", true).
		Scan(ctx); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return publicProfilePageMetadata{}, false, nil
		}
		return publicProfilePageMetadata{}, false, err
	}
	visibility := publicprofiles.Parse(user.PublicProfileVisibilityJSON)
	metadata := publicProfilePageMetadata{
		Username: user.Username,
	}
	if visibility.Has(publicprofiles.FieldDisplayName) {
		metadata.DisplayName = strings.TrimSpace(user.DisplayName)
	}
	if visibility.Has(publicprofiles.FieldAvatar) {
		metadata.AvatarURL = strings.TrimSpace(user.AvatarURL)
	}
	return metadata, true, nil
}

func renderPublicProfileHTML(indexData []byte, metadata *publicProfilePageMetadata, publicURL string) []byte {
	head := `<title data-openpost-profile-meta>Public profile - OpenPost</title>
		<meta data-openpost-profile-meta name="description" content="Public OpenPost publishing profile.">
		<meta data-openpost-profile-meta name="robots" content="noindex">`
	if metadata != nil {
		displayName := metadata.DisplayName
		if displayName == "" {
			displayName = "@" + metadata.Username
		}
		title := displayName + " (@" + metadata.Username + ") - OpenPost"
		description := "See " + displayName + "'s public publishing activity on OpenPost."
		canonicalURL := strings.TrimRight(publicURL, "/") + "/u/" + url.PathEscape(metadata.Username)
		head = profileMetadataTags(title, description, canonicalURL, metadata.AvatarURL)
	}
	htmlDocument := string(indexData)
	if !strings.Contains(htmlDocument, "<head>") {
		return indexData
	}
	return []byte(strings.Replace(htmlDocument, "<head>", "<head>\n\t\t"+head, 1))
}

func profileMetadataTags(title, description, canonicalURL, avatarURL string) string {
	escapedTitle := html.EscapeString(title)
	escapedDescription := html.EscapeString(description)
	escapedURL := html.EscapeString(canonicalURL)
	tags := `<title data-openpost-profile-meta>` + escapedTitle + `</title>
		<meta data-openpost-profile-meta name="description" content="` + escapedDescription + `">
		<meta data-openpost-profile-meta name="robots" content="index, follow">
		<link data-openpost-profile-meta rel="canonical" href="` + escapedURL + `">
		<meta data-openpost-profile-meta property="og:type" content="profile">
		<meta data-openpost-profile-meta property="og:title" content="` + escapedTitle + `">
		<meta data-openpost-profile-meta property="og:description" content="` + escapedDescription + `">
		<meta data-openpost-profile-meta property="og:url" content="` + escapedURL + `">
		<meta data-openpost-profile-meta name="twitter:card" content="summary">`
	if isPublicHTTPURL(avatarURL) {
		tags += `
		<meta data-openpost-profile-meta property="og:image" content="` + html.EscapeString(avatarURL) + `">`
	}
	return tags
}

func isPublicHTTPURL(value string) bool {
	parsed, err := url.Parse(value)
	return err == nil && parsed.Host != "" && (parsed.Scheme == "http" || parsed.Scheme == "https")
}

func serveStaticAsset(c echo.Context, webFS fs.FS, relPath string, originalInfo fs.FileInfo) error {
	assetPath := relPath
	contentEncoding := ""
	if c.Request().Header.Get("Range") == "" {
		assetPath, contentEncoding = precompressedAssetPath(
			webFS,
			relPath,
			c.Request().Header.Get("Accept-Encoding"),
		)
	}

	file, err := http.FS(webFS).Open(assetPath)
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound)
	}
	defer file.Close()

	responseHeaders := c.Response().Header()
	addVaryHeader(responseHeaders, "Accept-Encoding")
	if contentType := mime.TypeByExtension(path.Ext(relPath)); contentType != "" {
		responseHeaders.Set("Content-Type", contentType)
	}
	if contentEncoding != "" {
		responseHeaders.Set("Content-Encoding", contentEncoding)
	}
	if isImmutableAsset(relPath) {
		responseHeaders.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else if relPath == "sw.js" || relPath == "pwa-cache-cleanup.js" || relPath == "manifest.webmanifest" {
		responseHeaders.Set("Cache-Control", "no-cache")
	}

	info := originalInfo
	if assetPath != relPath {
		if compressedInfo, statErr := fs.Stat(webFS, assetPath); statErr == nil {
			info = compressedInfo
		}
	}
	c.Set(logging.StaticAssetKey, true)
	http.ServeContent(
		c.Response(),
		c.Request(),
		path.Base(relPath),
		info.ModTime(),
		file,
	)
	return nil
}

func precompressedAssetPath(webFS fs.FS, relPath, acceptEncoding string) (string, string) {
	bestPath := relPath
	bestEncoding := ""
	bestQuality := 0.0
	for _, candidate := range []struct {
		name     string
		suffix   string
		encoding string
	}{
		{name: "br", suffix: ".br", encoding: "br"},
		{name: "gzip", suffix: ".gz", encoding: "gzip"},
	} {
		quality := contentEncodingQuality(acceptEncoding, candidate.name)
		if quality <= bestQuality {
			continue
		}
		compressedPath := relPath + candidate.suffix
		if _, err := fs.Stat(webFS, compressedPath); err == nil {
			bestPath = compressedPath
			bestEncoding = candidate.encoding
			bestQuality = quality
		}
	}
	return bestPath, bestEncoding
}

func contentEncodingQuality(header, desired string) float64 {
	desiredQuality := -1.0
	wildcardQuality := -1.0
	for _, item := range strings.Split(header, ",") {
		parts := strings.Split(strings.TrimSpace(item), ";")
		name := strings.ToLower(strings.TrimSpace(parts[0]))
		quality := 1.0
		for _, parameter := range parts[1:] {
			key, value, found := strings.Cut(strings.TrimSpace(parameter), "=")
			if !found || !strings.EqualFold(strings.TrimSpace(key), "q") {
				continue
			}
			parsed, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
			if err != nil {
				quality = 0
			} else {
				quality = parsed
			}
		}
		if name == desired {
			desiredQuality = quality
		}
		if name == "*" {
			wildcardQuality = quality
		}
	}
	if desiredQuality >= 0 {
		return desiredQuality
	}
	return wildcardQuality
}

func addVaryHeader(header http.Header, value string) {
	for _, item := range strings.Split(header.Get("Vary"), ",") {
		if strings.EqualFold(strings.TrimSpace(item), value) {
			return
		}
	}
	header.Add("Vary", value)
}

func isImmutableAsset(relPath string) bool {
	if strings.HasPrefix(relPath, "_app/immutable/") {
		return true
	}
	if !strings.HasPrefix(relPath, "image-editor-models/") {
		return false
	}
	filename := path.Base(relPath)
	if len(filename) != 64 {
		return false
	}
	for _, character := range filename {
		if (character < '0' || character > '9') && (character < 'a' || character > 'f') {
			return false
		}
	}
	return true
}
