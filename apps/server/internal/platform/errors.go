package platform

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/providerlimits"
)

var safeProviderCode = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,96}$`)

const metaUnavailableTargetCode = "meta:nonexistent:100:33"

// MetaMediaDownloadFailedCode is Threads failing to download a media URL.
const MetaMediaDownloadFailedCode = "meta:media_download_failed:1:2207052"

// HTTPError preserves bounded provider diagnostics without retaining response
// bodies, post text, tokens, or request URLs.
type HTTPError struct {
	StatusCode int
	Code       string
	Subcode    string
	TraceID    string
	RetryAfter time.Duration

	// raw is what the provider sent. Classification replaces the exported
	// status and code with recovery values, and only ever reads raw.
	raw providerFacts
}

// providerFacts are captured once, before anything overwrites them. Errors
// embedded in an HTTP 200 body start with status 400.
type providerFacts struct {
	captured  bool
	status    int
	code      string
	subcode   string
	duplicate bool
}

// providerFacts returns what the provider sent. An error built without
// NewHTTPError has not been classified yet, so its fields still are the facts.
func (e *HTTPError) providerFacts() providerFacts {
	if e.raw.captured {
		return e.raw
	}
	return providerFacts{captured: true, status: e.StatusCode, code: e.Code, subcode: e.Subcode}
}

// providerHTTPStatus returns the status before Meta recovery mapping.
func (e *HTTPError) providerHTTPStatus() int { return e.providerFacts().status }

func (e *HTTPError) Error() string {
	trace := ""
	if e.TraceID != "" {
		trace = fmt.Sprintf(", trace %s", e.TraceID)
	}
	if e.Code != "" && e.Subcode != "" {
		return fmt.Sprintf("provider request failed with status %d (code %s, subcode %s%s)", e.StatusCode, e.Code, e.Subcode, trace)
	}
	if e.Code != "" {
		return fmt.Sprintf("provider request failed with status %d (code %s%s)", e.StatusCode, e.Code, trace)
	}
	return fmt.Sprintf("provider request failed with status %d", e.StatusCode)
}

func NewHTTPError(statusCode int, headers http.Header, responseBody []byte) error {
	code, subcode, traceID := providerErrorMetadata(responseBody)
	retryAfter := ParseRetryAfter(headers.Get("Retry-After"), time.Now().UTC())
	if metaDelay := parseMetaUsageRetryAfter(headers); metaDelay > retryAfter {
		retryAfter = metaDelay
	}
	return &HTTPError{
		StatusCode: statusCode,
		Code:       code,
		Subcode:    subcode,
		TraceID:    traceID,
		RetryAfter: retryAfter,
		raw: providerFacts{
			captured: true, status: statusCode, code: code, subcode: subcode,
			duplicate: reportsDuplicatePost(responseBody),
		},
	}
}

// reportsDuplicatePost recognizes refusals that only name the duplicate in
// their message, such as X's. The message itself is not kept.
func reportsDuplicatePost(body []byte) bool {
	if len(body) > 256*1024 {
		return false
	}
	lower := strings.ToLower(string(body))
	for _, phrase := range []string{"duplicate content", "duplicate post", "duplicate status", "status is a duplicate"} {
		if strings.Contains(lower, phrase) {
			return true
		}
	}
	return false
}

func providerErrorMetadata(body []byte) (string, string, string) {
	if len(body) == 0 || len(body) > 256*1024 {
		return "", "", ""
	}
	var payload map[string]any
	if json.Unmarshal(body, &payload) != nil {
		return "", "", ""
	}
	candidates := []any{payload["code"], payload["error_code"], payload["type"], payload["error"]}
	subcodeCandidates := []any{payload["error_subtype"]}
	traceCandidates := []any{payload["fbtrace_id"], payload["trace_id"]}
	if nested, ok := payload["error"].(map[string]any); ok {
		candidates = append(candidates, nested["code"], nested["type"])
		subcodeCandidates = append(subcodeCandidates, nested["error_subcode"], nested["subcode"])
		traceCandidates = append(traceCandidates, nested["fbtrace_id"], nested["trace_id"])
	}
	return firstSafeProviderCode(candidates), firstSafeProviderCode(subcodeCandidates),
		firstSafeProviderCode(traceCandidates)
}

// MediaItemError records a failed container operation. Index is one-based
// for carousel children and zero for the post's own container.
type MediaItemError struct {
	Index     int
	Operation string
	Err       error
}

// Provider operations recorded on MediaItemError.
const (
	MediaItemCreateContainer  = "create_container"
	MediaItemContainerStatus  = "container_status"
	MediaItemPublishContainer = "publish_container"
)

func (e *MediaItemError) Error() string {
	if e.Index == 0 {
		return fmt.Sprintf("%s: %v", e.Operation, e.Err)
	}
	return fmt.Sprintf("carousel item %d (%s): %v", e.Index, e.Operation, e.Err)
}

func (e *MediaItemError) Unwrap() error { return e.Err }

// FailedMediaItem returns the one-based media item a publish failed on, or
// zero when the failure is not tied to one item.
func FailedMediaItem(err error) int {
	var itemErr *MediaItemError
	if errors.As(err, &itemErr) {
		return itemErr.Index
	}
	return 0
}

func ProviderErrorDiagnostic(err error) string {
	parts := make([]string, 0, 4)
	var itemErr *MediaItemError
	if errors.As(err, &itemErr) {
		if itemErr.Index > 0 {
			parts = append(parts, fmt.Sprintf("media_item=%d", itemErr.Index))
		}
		parts = append(parts, "operation="+itemErr.Operation)
	}
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return strings.Join(parts, " ")
	}
	if providerErr.Subcode != "" {
		parts = append(parts, "subcode="+providerErr.Subcode)
	}
	if providerErr.TraceID != "" {
		parts = append(parts, "trace_id="+providerErr.TraceID)
	}
	return strings.Join(parts, " ")
}

func firstSafeProviderCode(candidates []any) string {
	for _, candidate := range candidates {
		var code string
		switch value := candidate.(type) {
		case string:
			code = strings.TrimSpace(value)
		case float64:
			code = strconv.FormatInt(int64(value), 10)
		}
		if safeProviderCode.MatchString(code) {
			return code
		}
	}
	return ""
}

// A recovery code such as a rate limit cannot prove that threads_publish
// was refused. The write fence uses the HTTP status to decide replay safety.
func normalizeThreadsPublishError(err error) error {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return err
	}
	status := providerErr.providerHTTPStatus()
	err = normalizeMetaPublishError(err)
	if isMetaServerStatus(status) {
		providerErr.StatusCode = status
	}
	return err
}

// normalizeMetaPublishError replaces the status and code with Meta recovery
// values. It reads only what Meta sent, so repeated passes change nothing. An
// error that already carries another status or code was classified before, here
// or by an adapter that knew more, and stays as it is.
func normalizeMetaPublishError(err error) error {
	var providerErr *HTTPError
	if !errors.As(err, &providerErr) {
		return err
	}
	raw := providerErr.providerFacts()
	if providerErr.StatusCode != raw.status || providerErr.Code != raw.code {
		return err
	}
	providerErr.raw = raw
	providerErr.StatusCode, providerErr.Code = classifyMetaAnswer(raw)
	return err
}

// classifyMetaAnswer returns the recovery status and code for a Meta answer.
func classifyMetaAnswer(raw providerFacts) (int, string) {
	status, code, subcode := raw.status, raw.code, raw.subcode
	if strings.HasPrefix(code, "meta:") {
		// Rebuilt from a stored attempt, which keeps the classified code.
		return status, code
	}
	if mapping, ok := metaExactMappings[metaCodeKey{code, subcode}]; ok {
		return mapping.apply(status)
	}
	if mapping, ok := metaSubcodeMappings[subcode]; ok {
		return mapping.apply(status)
	}
	if mapping, ok := metaCodeMappings[code]; ok {
		return mapping.apply(status)
	}
	if !isMetaTerminalMediaCode(code) && isMetaTerminalMediaCode(subcode) && !isMetaServerStatus(status) {
		// Meta often sends a generic code and names the cause in the subcode,
		// such as 9 with 2207042 for the daily limit.
		code = subcode
	}
	if isMetaTerminalMediaCode(code) {
		// Other known Instagram container/media rejections from Postiz
		// handleErrors. Terminal: the media or request must change.
		return http.StatusBadRequest, "meta:media_rejected:" + code
	}
	if code == "" {
		// Postiz #2127: Meta outage pages ("Sorry, something went wrong")
		// arrive as non-JSON bodies, so no code survives. A 429/5xx status
		// is still a transient signal worth retrying.
		if status == http.StatusTooManyRequests || status >= http.StatusInternalServerError {
			code = "meta:transient"
		}
		return status, code
	}
	if _, parseErr := strconv.Atoi(code); parseErr == nil {
		code = "meta:" + code
	}
	return status, code
}

type metaCodeKey struct {
	code    string
	subcode string
}

type metaMapping struct {
	status int
	code   string
	// serverErrorCode names the outcome when Meta answered with HTTP 5xx or
	// 408. The mapping then keeps the provider's status instead of forcing
	// mapping.status: a write that Meta may already have accepted must not
	// become a definite client-error rejection that is safe to repeat.
	serverErrorCode string
}

func (mapping metaMapping) apply(status int) (int, string) {
	if mapping.serverErrorCode != "" && isMetaServerStatus(status) {
		return status, mapping.serverErrorCode
	}
	if mapping.status != 0 {
		status = mapping.status
	}
	return status, mapping.code
}

// isMetaServerStatus reports a status that leaves the outcome of a write
// unknown, which downstream write tracking treats as ambiguous.
func isMetaServerStatus(status int) bool {
	return status >= http.StatusInternalServerError || status == http.StatusRequestTimeout
}

// metaExactMappings classifies {code, subcode} pairs where the subcode
// changes the recovery action (Postiz #2127).
var metaExactMappings = map[metaCodeKey]metaMapping{
	{code: "9007", subcode: "2207027"}: {status: http.StatusServiceUnavailable, code: "meta:media_not_ready:9007:2207027"},
	{code: "9004", subcode: "2207052"}: {status: http.StatusBadRequest, code: "meta:media_not_ready:9004:2207052"},
	{code: "110", subcode: "2207018"}:  {status: http.StatusBadRequest, code: "meta:invalid_collaborator:110:2207018"},
	{code: "20", subcode: "1772107"}:   {status: http.StatusBadRequest, code: "meta:first_comment_rejected:20:1772107"},
	{code: "9", subcode: "2207078"}:    {status: http.StatusTooManyRequests, code: "meta:trial_reel_limit:2207078"},
	{code: "368", subcode: "1390008"}:  {status: http.StatusTooManyRequests, code: "meta:rate_limit:368:1390008"},
	// Meta put the account behind a security checkpoint. The token is still
	// valid, so a refresh cannot help; the user must log in at facebook.com,
	// complete the check, then reconnect.
	{code: "190", subcode: "459"}: {status: http.StatusUnauthorized, code: "meta:checkpoint:190:459"},
	// The Facebook user no longer has a role on the Page. Only a Page admin
	// granting a role plus a reconnect can fix it.
	{code: "190", subcode: "492"}: {status: http.StatusForbidden, code: "meta:missing_page_role:190:492"},
	// Graph cannot access this object or perform the requested operation.
	// This can reflect permissions or object availability, not only deletion.
	{code: "100", subcode: "33"}: {status: http.StatusBadRequest, code: metaUnavailableTargetCode},
	// Meta timed out fetching the media URL during container creation; retrying
	// container creation is safe and transient.
	{code: "-2", subcode: "2207003"}: {status: http.StatusServiceUnavailable, code: "meta:media_download_timeout:2207003"},
	// Threads could not download a media URL. The adapter already retried
	// the container creation; the post content is not at fault.
	{code: "1", subcode: "2207052"}: {status: http.StatusBadRequest, code: MetaMediaDownloadFailedCode, serverErrorCode: "meta:transient:1"},
}

var metaSubcodeMappings = map[string]metaMapping{
	// Threads rejects some text posts with an invalid link attachment under
	// subcode 4279047 (is_transient: false). Terminal: the link must change.
	"4279047": {status: http.StatusBadRequest, code: "meta:invalid_link_attachment:4279047"},
}

// metaCodeMappings classifies by code alone. 2207082/2207085 come from
// Postiz #2137/#2152: silent-audio processing failures may succeed on
// retry, while format failures need new media.
var metaCodeMappings = map[string]metaMapping{
	"2207078": {status: http.StatusTooManyRequests, code: "meta:trial_reel_limit:2207078"},
	"190":     {status: http.StatusUnauthorized, code: "meta:token_expired:190"},
	"2207082": {code: "meta:media_silent_audio:2207082"},
	"2207085": {status: http.StatusBadRequest, code: "meta:media_format:2207085"},
	"10":      {status: http.StatusForbidden, code: "meta:permission:10"},
	"200":     {status: http.StatusForbidden, code: "meta:permission:200"},
	"4":       {status: http.StatusTooManyRequests, code: "meta:rate_limit:4"},
	"17":      {status: http.StatusTooManyRequests, code: "meta:rate_limit:17"},
	"32":      {status: http.StatusTooManyRequests, code: "meta:rate_limit:32"},
	"613":     {status: http.StatusTooManyRequests, code: "meta:rate_limit:613"},
	"80000":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80000"},
	"80001":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80001"},
	"80002":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80002"},
	"80003":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80003"},
	"80004":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80004"},
	"80006":   {status: http.StatusTooManyRequests, code: "meta:rate_limit:80006"},
	// Code 1 is Meta's generic "unknown error". It is a rejection only when
	// Meta answers with a client error; after a 5xx or 408 the write may
	// already have been accepted.
	"1": {status: http.StatusBadRequest, code: "meta:rejected:1", serverErrorCode: "meta:transient:1"},
	"2": {status: http.StatusServiceUnavailable, code: "meta:transient:2"},
}

// isMetaTerminalMediaCode reports whether a numeric Meta code is a known
// terminal Instagram media/container rejection (Postiz handleErrors).
func isMetaTerminalMediaCode(code string) bool {
	switch code {
	case "2207001", "2207005", "2207009", "2207023", "2207027",
		"2207042", "2207051", "2207053", "2207077", "36001", "36003":
		return true
	default:
		return false
	}
}

// MetaFailureMessageForItem returns a curated user-facing message for a
// normalized Meta error code, naming the one-based media item that failed
// when item > 0. Unknown codes get an empty string so callers fall back to
// their generic message. Messages are fixed strings: provider response text
// never flows into them.
func MetaFailureMessageForItem(code string, item int) string {
	if code == MetaMediaDownloadFailedCode {
		subject := "the media"
		if item > 0 {
			subject = fmt.Sprintf("carousel item %d", item)
		}
		return "Threads could not download " + subject + ". Check that the media URL is public, then retry."
	}
	if message, ok := metaFailureMessages[code]; ok {
		return message
	}
	if strings.HasPrefix(code, "meta:media_rejected:") {
		if message, ok := metaMediaRejectedMessages[strings.TrimPrefix(code, "meta:media_rejected:")]; ok {
			return message
		}
		return "Instagram could not process this media. Replace the media before publishing again."
	}
	return ""
}

var metaFailureMessages = map[string]string{
	"meta:trial_reel_limit:2207078":          "Instagram has temporarily limited Trial Reels for this account. Wait for the limit to reset or turn off Trial Reel before publishing again.",
	"meta:rate_limit:368:1390008":            "Facebook temporarily limited posting for this account. OpenPost will retry later.",
	"meta:checkpoint:190:459":                "Facebook asked for a security check. Log in at facebook.com, complete it, then reconnect this account and try again.",
	"meta:checkpoint:instagram":              "Instagram asked for a login check. Log in at instagram.com, follow its instructions, then reconnect this account.",
	"meta:missing_page_role:190:492":         "Your Facebook user no longer has a role on this Page. Ask a Page admin to grant you a role, then reconnect this account.",
	metaUnavailableTargetCode:                "Meta cannot access this object or perform this action. Check the account permissions and the object in Instagram or Facebook. If the post is already live, do not publish it again.",
	"meta:media_silent_audio:2207082":        "Instagram could not process this video. If you attached audio to a video that has no sound track, set the original video volume to 0 and try again.",
	"meta:media_format:2207085":              "Instagram could not process the video. Check the video format, duration, and resolution, then try again.",
	"meta:media_not_ready:9004:2207052":      "Instagram did not finish preparing the media container. OpenPost retried the safe creation step. You can try again later.",
	"meta:invalid_collaborator:110:2207018":  "Instagram rejected a collaborator. Check that each collaborator is eligible and accepts collaboration invites, then edit the post.",
	"meta:first_comment_rejected:20:1772107": "Instagram published the post but rejected its first comment. Review the comment and add it manually.",
	"meta:invalid_link_attachment:4279047":   "Threads rejected the link in this post as an invalid link attachment. Check the link and try again.",
	"meta:media_url_blocked_by_robots":       "Meta's media crawler was blocked by robots.txt when fetching your media URL. Allow meta-externalfetcher on your public media host (for example, disable Cloudflare managed AI crawler blocking on the media path), then try again.",
}

const instagramImageShapeMessage = "Instagram rejected the shape of a picture. It takes shapes from " +
	providerlimits.InstagramTallestImage + " to " + providerlimits.InstagramWidestImage + ". Crop the picture, then publish again."

var metaMediaRejectedMessages = map[string]string{
	"2207001": "Instagram flagged this post as spam. Try again with different content.",
	"2207005": "Instagram does not take this image format. Replace the image, then publish again.",
	"2207009": instagramImageShapeMessage,
	"2207023": "Instagram does not take this type of file. Replace it, then publish again.",
	"2207027": "Instagram could not process the media. Try again later or contact support.",
	"2207042": "Instagram has reached its daily post limit for this account. Publish again tomorrow.",
	"2207051": "Instagram blocked this post, but it may be live anyway. Check Instagram before you publish again.",
	"2207053": "Instagram rejected this video because it exceeded one or more video limits. Check the file size, resolution, bitrate, and format, then try again.",
	"2207077": "Instagram could not download the video. Publish again.",
	"36001":   "Instagram rejected the image's resolution. Use one up to 1920 x 1080 pixels, then publish again.",
	"36003":   instagramImageShapeMessage,
}

// ParseRetryAfter accepts an HTTP date or unsigned delta seconds. Saturate
// large delays just as time.Time.Sub does for dates outside duration range.
func ParseRetryAfter(value string, now time.Time) time.Duration {
	value = strings.TrimSpace(value)
	if value == "" {
		return 0
	}
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil || errors.Is(err, strconv.ErrRange) {
		const longest = time.Duration(1<<63 - 1)
		if seconds > uint64(longest/time.Second) {
			return longest
		}
		return time.Duration(seconds) * time.Second
	}
	if retryAt, err := http.ParseTime(value); err == nil && retryAt.After(now) {
		return retryAt.Sub(now)
	}
	return 0
}

const maxMetaUsageRetryAfter = 60 * time.Minute

// parseMetaUsageRetryAfter extracts estimated_time_to_regain_access (in minutes)
// from Meta's X-Business-Use-Case-Usage response header so rate-limited calls
// respect Meta's advertised cooldown window.
func parseMetaUsageRetryAfter(headers http.Header) time.Duration {
	if headers == nil {
		return 0
	}
	raw := strings.TrimSpace(headers.Get("X-Business-Use-Case-Usage"))
	if raw == "" || len(raw) > 64*1024 {
		return 0
	}
	var buckets map[string][]struct {
		EstimatedTimeToRegainAccess int `json:"estimated_time_to_regain_access"`
	}
	if json.Unmarshal([]byte(raw), &buckets) != nil {
		return 0
	}
	maxMinutes := 0
	for _, entries := range buckets {
		for _, entry := range entries {
			if entry.EstimatedTimeToRegainAccess > maxMinutes {
				maxMinutes = entry.EstimatedTimeToRegainAccess
			}
		}
	}
	if maxMinutes <= 0 {
		return 0
	}
	return time.Duration(min(maxMinutes, int(maxMetaUsageRetryAfter/time.Minute))) * time.Minute
}

// OAuth steps a connection failure can name without exposing provider text.
const (
	OAuthStepCodeExchange           = "code_exchange"
	OAuthStepLongLivedTokenExchange = "long_lived_token_exchange"
)

// OAuthStepError records which request of a multi-request OAuth exchange
// failed, so a diagnostic can tell a rejected code apart from a rejected
// token upgrade.
type OAuthStepError struct {
	Step string
	Err  error
}

func (e *OAuthStepError) Error() string { return e.Err.Error() }
func (e *OAuthStepError) Unwrap() error { return e.Err }

// OAuthFailedStep returns the failing OAuth step recorded in err, if any.
func OAuthFailedStep(err error) string {
	var stepErr *OAuthStepError
	if errors.As(err, &stepErr) {
		return stepErr.Step
	}
	return ""
}
