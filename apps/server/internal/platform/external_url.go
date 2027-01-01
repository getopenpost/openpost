package platform

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
)

var (
	externalURLTokenPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	externalURLRkeyPattern   = regexp.MustCompile(`^[A-Za-z0-9._~:-]{1,128}$`)
	linkedinURNPattern       = regexp.MustCompile(`^urn:li:(share|ugcPost|activity):[A-Za-z0-9_-]{1,128}$`)
	linkedinPostSlugPattern  = regexp.MustCompile(`[-_](share|ugcPost|activity)-([0-9]{1,32})(?:-[A-Za-z0-9_]{1,32})?$`)
	hexUUIDPattern           = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	externalURLCountryDomain = map[string]struct{}{
		"ar": {}, "at": {}, "au": {}, "be": {}, "br": {}, "ca": {}, "ch": {}, "cl": {},
		"cn": {}, "co": {}, "cz": {}, "de": {}, "dk": {}, "es": {}, "fi": {}, "fr": {},
		"gr": {}, "hk": {}, "hu": {}, "id": {}, "ie": {}, "il": {}, "in": {}, "it": {},
		"jp": {}, "kr": {}, "mx": {}, "my": {}, "nl": {}, "no": {}, "nz": {}, "pe": {},
		"ph": {}, "pl": {}, "pt": {}, "ro": {}, "ru": {}, "se": {}, "sg": {}, "sk": {},
		"th": {}, "tr": {}, "tw": {}, "uk": {}, "us": {}, "vn": {}, "za": {},
	}
	pinterestRegionalHosts = map[string]struct{}{
		"pinterest.com":    {},
		"pinterest.at":     {},
		"pinterest.be":     {},
		"pinterest.ca":     {},
		"pinterest.ch":     {},
		"pinterest.cl":     {},
		"pinterest.co.kr":  {},
		"pinterest.co.uk":  {},
		"pinterest.com.au": {},
		"pinterest.com.br": {},
		"pinterest.com.mx": {},
		"pinterest.de":     {},
		"pinterest.dk":     {},
		"pinterest.es":     {},
		"pinterest.fr":     {},
		"pinterest.ie":     {},
		"pinterest.it":     {},
		"pinterest.jp":     {},
		"pinterest.nl":     {},
		"pinterest.nz":     {},
		"pinterest.ph":     {},
		"pinterest.pl":     {},
		"pinterest.pt":     {},
		"pinterest.ru":     {},
		"pinterest.se":     {},
	}
	googleBusinessAllowedHosts = map[string]struct{}{
		"business.google.com": {},
		"g.co":                {},
		"google.com":          {},
		"local.google.com":    {},
		"maps.google.com":     {},
		"posts.gle":           {},
		"search.google.com":   {},
		"www.google.com":      {},
	}
	googleBusinessTrackingParams = map[string]struct{}{
		"cshid":    {},
		"ei":       {},
		"entry":    {},
		"fbclid":   {},
		"g_ep":     {},
		"g_st":     {},
		"gclid":    {},
		"gl":       {},
		"gs_lcrp":  {},
		"hl":       {},
		"ictx":     {},
		"ie":       {},
		"oe":       {},
		"oq":       {},
		"rlz":      {},
		"sa":       {},
		"sca_esv":  {},
		"sclient":  {},
		"source":   {},
		"sourceid": {},
		"uact":     {},
		"ved":      {},
	}
)

type externalURLMatcher func(*parsedExternalURL, NativePostItem) bool

var externalURLMatchers = map[string]externalURLMatcher{
	providerYouTube:        matchYouTubeExternalURL,
	providerTikTok:         matchTikTokExternalURL,
	providerInstagram:      matchInstagramExternalURL,
	providerThreads:        matchThreadsExternalURL,
	providerFacebook:       matchFacebookExternalURL,
	providerLinkedIn:       matchLinkedInExternalURL,
	providerBluesky:        matchBlueskyExternalURL,
	providerMastodon:       matchMastodonExternalURL,
	providerPixelfed:       matchPixelfedExternalURL,
	providerPeerTube:       matchPeerTubeExternalURL,
	providerLemmy:          matchCommunityExternalURL,
	providerPieFed:         matchCommunityExternalURL,
	providerPinterest:      matchPinterestExternalURL,
	providerGoogleBusiness: matchGoogleBusinessExternalURL,
}

type parsedExternalURL struct {
	raw      *url.URL
	host     string
	port     string
	segments []string
	query    url.Values
}

// ExternalPostURLMatches reports whether a user-pasted post URL safely matches
// a verified account-authored NativePostItem for network. It never fetches
// user URLs or guesses authorship: lookalike domains, non-HTTPS URLs,
// credentials, path traversal, and conflicting identity query parameters are
// rejected, while tracking query parameters are ignored safely.
// X is barred from all external tracking and never matches.
func ExternalPostURLMatches(network, rawURL string, item NativePostItem) bool {
	matcher, ok := externalURLMatchers[strings.ToLower(strings.TrimSpace(network))]
	if !ok {
		return false
	}
	if strings.TrimSpace(item.ProviderPostID) == "" && item.ExternalURL == "" {
		return false
	}
	parsed, ok := parseExternalPostURL(rawURL)
	if !ok {
		return false
	}
	return matcher(parsed, item)
}

func parseExternalPostURL(raw string) (*parsedExternalURL, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 4096 || hasDisallowedURLChars(trimmed) {
		return nil, false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.User != nil || parsed.Opaque != "" {
		return nil, false
	}
	host := strings.ToLower(parsed.Hostname())
	if !validExternalHost(host) {
		return nil, false
	}
	port := parsed.Port()
	if port == "443" {
		port = ""
	}
	segments, ok := parseExternalPathSegments(parsed)
	if !ok {
		return nil, false
	}
	query, err := url.ParseQuery(parsed.RawQuery)
	if err != nil {
		return nil, false
	}
	return &parsedExternalURL{
		raw:      parsed,
		host:     host,
		port:     port,
		segments: segments,
		query:    query,
	}, true
}

func hasDisallowedURLChars(raw string) bool {
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c <= 0x20 || c == 0x7f || c == '\\' {
			return true
		}
	}
	return false
}

func validExternalHost(host string) bool {
	return host != "" &&
		!strings.HasPrefix(host, ".") &&
		!strings.HasSuffix(host, ".") &&
		!strings.Contains(host, "..") &&
		!strings.ContainsAny(host, "@\\")
}

func parseExternalPathSegments(parsed *url.URL) ([]string, bool) {
	escapedPath := strings.ToLower(parsed.EscapedPath())
	if strings.Contains(escapedPath, "%2f") || strings.Contains(escapedPath, "%5c") || strings.Contains(escapedPath, "%00") {
		return nil, false
	}
	trimmedPath := strings.Trim(parsed.Path, "/")
	if trimmedPath == "" {
		return nil, true
	}
	parts := strings.Split(trimmedPath, "/")
	segments := make([]string, 0, len(parts))
	for _, seg := range parts {
		if seg == "" || seg == "." || seg == ".." {
			return nil, false
		}
		segments = append(segments, seg)
	}
	return segments, true
}

func singleQueryValue(q url.Values, key string) (string, bool) {
	vals, ok := q[key]
	if !ok || len(vals) == 0 {
		return "", false
	}
	first := strings.TrimSpace(vals[0])
	if first == "" {
		return "", false
	}
	for _, value := range vals[1:] {
		if strings.TrimSpace(value) != first {
			return "", false
		}
	}
	return first, true
}

func sameInstanceOrigin(a, b *parsedExternalURL) bool {
	return a != nil && b != nil && a.host == b.host && a.port == b.port
}

func extractAtHandle(seg string) (string, bool) {
	if !strings.HasPrefix(seg, "@") || len(seg) <= 1 {
		return "", false
	}
	return strings.ToLower(strings.TrimPrefix(seg, "@")), true
}

func collectItemStrings(values ...string) map[string]struct{} {
	set := make(map[string]struct{}, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			set[trimmed] = struct{}{}
		}
	}
	return set
}

func matchByExtractedID(parsed *parsedExternalURL, item NativePostItem, extract func(*parsedExternalURL) string) bool {
	targetID := extract(parsed)
	if targetID == "" {
		return false
	}
	ids := collectItemStrings(item.ProviderPostID)
	for _, alias := range item.IdentityAliases {
		if trimmed := strings.TrimSpace(alias); trimmed != "" {
			ids[trimmed] = struct{}{}
		}
	}
	if itemURL, ok := parseExternalPostURL(string(item.ExternalURL)); ok {
		if id := extract(itemURL); id != "" {
			ids[id] = struct{}{}
		}
	}
	_, matched := ids[targetID]
	return matched
}

func matchExactShortlink(parsed *parsedExternalURL, item NativePostItem) bool {
	if len(parsed.segments) != 1 || !externalURLTokenPattern.MatchString(parsed.segments[0]) {
		return false
	}
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	return ok && itemURL.port == "" && itemURL.host == parsed.host && slices.Equal(parsed.segments, itemURL.segments)
}

// sanitizeProviderExternalURL returns rawURL only when it parses as a valid
// link on the provider's own allowlisted domain; otherwise it returns "".
func sanitizeProviderExternalURL(provider, rawURL string) string {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return ""
	}
	parsed, ok := parseExternalPostURL(trimmed)
	if !ok {
		return ""
	}
	switch provider {
	case providerTikTok:
		if extractTikTokPostID(parsed) != "" || isTikTokShortHost(parsed.host) || isTikTokPathShortlink(parsed) {
			return trimmed
		}
	case providerInstagram:
		if _, valid := extractInstagramRef(parsed); valid {
			return trimmed
		}
	case providerThreads:
		if _, valid := extractThreadsRef(parsed); valid {
			return trimmed
		}
	case providerFacebook:
		if _, valid := extractFacebookRef(parsed); valid {
			return trimmed
		}
	}
	return ""
}

// --- YouTube ---

func extractYouTubeVideoID(u *parsedExternalURL) string {
	if u == nil || u.port != "" {
		return ""
	}
	switch u.host {
	case "youtu.be", "www.youtu.be":
		if len(u.segments) == 1 && externalURLTokenPattern.MatchString(u.segments[0]) {
			return u.segments[0]
		}
	case "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com":
		if len(u.segments) == 1 && u.segments[0] == "watch" {
			if id, ok := singleQueryValue(u.query, "v"); ok && externalURLTokenPattern.MatchString(id) {
				return id
			}
			return ""
		}
		if len(u.segments) == 2 {
			switch u.segments[0] {
			case "shorts", "live", "embed", "v":
				if externalURLTokenPattern.MatchString(u.segments[1]) {
					return u.segments[1]
				}
			}
		}
	}
	return ""
}

func matchYouTubeExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	return matchByExtractedID(parsed, item, extractYouTubeVideoID)
}

// --- TikTok ---

func isTikTokHost(host string) bool {
	return host == "tiktok.com" || host == "www.tiktok.com" || host == "m.tiktok.com"
}

func isTikTokShortHost(host string) bool {
	return host == "vm.tiktok.com" || host == "vt.tiktok.com"
}

func isTikTokPathShortlink(u *parsedExternalURL) bool {
	return u != nil && u.port == "" && isTikTokHost(u.host) &&
		len(u.segments) == 2 && u.segments[0] == "t" && externalURLTokenPattern.MatchString(u.segments[1])
}

func extractTikTokPostID(u *parsedExternalURL) string {
	if u == nil || u.port != "" || !isTikTokHost(u.host) {
		return ""
	}
	if len(u.segments) == 2 {
		return extractTikTokTwoSegmentID(u.segments)
	}
	if len(u.segments) == 3 {
		return extractTikTokThreeSegmentID(u.segments)
	}
	return ""
}

func extractTikTokTwoSegmentID(segments []string) string {
	switch segments[0] {
	case "v":
		id := strings.TrimSuffix(segments[1], ".html")
		if numericContent.MatchString(id) {
			return id
		}
	case "embed":
		if numericContent.MatchString(segments[1]) {
			return segments[1]
		}
	}
	return ""
}

func extractTikTokThreeSegmentID(segments []string) string {
	if _, ok := extractAtHandle(segments[0]); ok &&
		(segments[1] == "video" || segments[1] == "photo") &&
		externalURLTokenPattern.MatchString(segments[2]) {
		return segments[2]
	}
	if segments[0] == "embed" && segments[1] == "v2" && numericContent.MatchString(segments[2]) {
		return segments[2]
	}
	return ""
}

func matchTikTokExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	if parsed.port != "" {
		return false
	}
	// Shortlinks cannot be resolved without fetching; only match when the
	// provider-supplied ExternalURL itself is the exact same shortlink.
	if isTikTokShortHost(parsed.host) {
		return matchExactShortlink(parsed, item)
	}
	if isTikTokPathShortlink(parsed) {
		itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
		return ok && isTikTokPathShortlink(itemURL) && parsed.segments[1] == itemURL.segments[1]
	}
	return matchByExtractedID(parsed, item, extractTikTokPostID)
}

// --- Instagram ---

type instagramURLRef struct {
	kind  string // "media" or "story"
	code  string
	owner string
}

func extractInstagramRef(u *parsedExternalURL) (instagramURLRef, bool) {
	if u == nil || u.port != "" {
		return instagramURLRef{}, false
	}
	switch u.host {
	case "instagram.com", "www.instagram.com", "m.instagram.com":
	default:
		return instagramURLRef{}, false
	}
	switch len(u.segments) {
	case 2:
		switch u.segments[0] {
		case "p", "reel", "reels", "tv":
			if externalURLTokenPattern.MatchString(u.segments[1]) {
				return instagramURLRef{kind: "media", code: u.segments[1]}, true
			}
		}
	case 3:
		if u.segments[0] == "stories" && u.segments[1] != "" && numericContent.MatchString(u.segments[2]) {
			return instagramURLRef{kind: "story", owner: strings.ToLower(u.segments[1]), code: u.segments[2]}, true
		}
		switch u.segments[1] {
		case "p", "reel", "reels", "tv":
			if u.segments[0] != "" && externalURLTokenPattern.MatchString(u.segments[2]) {
				return instagramURLRef{kind: "media", owner: strings.ToLower(u.segments[0]), code: u.segments[2]}, true
			}
		}
	}
	return instagramURLRef{}, false
}

func instagramRefMatches(target, itemRef instagramURLRef) bool {
	if itemRef.kind != target.kind || itemRef.code != target.code {
		return false
	}
	return itemRef.owner == "" || target.owner == "" || itemRef.owner == target.owner
}

func matchInstagramExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	target, ok := extractInstagramRef(parsed)
	if !ok {
		return false
	}
	candidates := make([]string, 0, 1+len(item.IdentityAliases))
	if item.ExternalURL != "" {
		candidates = append(candidates, string(item.ExternalURL))
	}
	candidates = append(candidates, item.IdentityAliases...)
	for _, raw := range candidates {
		itemURL, ok := parseExternalPostURL(raw)
		if !ok {
			continue
		}
		if itemRef, ok := extractInstagramRef(itemURL); ok && instagramRefMatches(target, itemRef) {
			return true
		}
	}
	return false
}

// --- Threads ---

type threadsURLRef struct {
	handle string
	code   string
}

func extractThreadsRef(u *parsedExternalURL) (threadsURLRef, bool) {
	if u == nil || u.port != "" {
		return threadsURLRef{}, false
	}
	switch u.host {
	case "threads.net", "www.threads.net", "threads.com", "www.threads.com":
	default:
		return threadsURLRef{}, false
	}
	if len(u.segments) == 3 && u.segments[1] == "post" && externalURLTokenPattern.MatchString(u.segments[2]) {
		if handle, ok := extractAtHandle(u.segments[0]); ok {
			return threadsURLRef{handle: handle, code: u.segments[2]}, true
		}
	}
	if len(u.segments) == 2 && u.segments[0] == "t" && externalURLTokenPattern.MatchString(u.segments[1]) {
		return threadsURLRef{code: u.segments[1]}, true
	}
	return threadsURLRef{}, false
}

func matchThreadsExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	target, ok := extractThreadsRef(parsed)
	if !ok {
		return false
	}
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	if !ok {
		return false
	}
	itemRef, ok := extractThreadsRef(itemURL)
	if !ok || itemRef.code != target.code {
		return false
	}
	return itemRef.handle == "" || target.handle == "" || itemRef.handle == target.handle
}

// --- Facebook ---

type facebookURLRef struct {
	kind       string // "post", "media", "short"
	pageID     string
	pageSlug   string
	objectID   string
	shortToken string
}

type facebookItemIdentity struct {
	pageID   string
	pageSlug string
	short    string
	postIDs  map[string]struct{}
	mediaIDs map[string]struct{}
}

func isFacebookHost(host string) bool {
	switch host {
	case "facebook.com", "www.facebook.com", "m.facebook.com", "web.facebook.com", "mbasic.facebook.com", "business.facebook.com":
		return true
	default:
		return false
	}
}

func setFacebookOwner(ref *facebookURLRef, owner string) {
	owner = strings.TrimSpace(owner)
	if owner == "" {
		return
	}
	if numericContent.MatchString(owner) {
		ref.pageID = owner
	} else {
		ref.pageSlug = strings.ToLower(owner)
	}
}

func extractFacebookRef(u *parsedExternalURL) (facebookURLRef, bool) {
	if u == nil || u.port != "" {
		return facebookURLRef{}, false
	}
	if u.host == "fb.watch" || u.host == "www.fb.watch" {
		if len(u.segments) == 1 && externalURLTokenPattern.MatchString(u.segments[0]) {
			return facebookURLRef{kind: "short", shortToken: u.segments[0]}, true
		}
		return facebookURLRef{}, false
	}
	if !isFacebookHost(u.host) || len(u.segments) == 0 {
		return facebookURLRef{}, false
	}
	if len(u.segments) == 1 {
		return extractFacebookSingleSegmentRef(u)
	}
	return extractFacebookMultiSegmentRef(u.segments)
}

func extractFacebookSingleSegmentRef(u *parsedExternalURL) (facebookURLRef, bool) {
	seg := u.segments[0]
	switch seg {
	case "permalink.php", "story.php":
		storyID, okStory := singleQueryValue(u.query, "story_fbid")
		ownerID, okOwner := singleQueryValue(u.query, "id")
		if !okStory || !okOwner || !externalURLTokenPattern.MatchString(storyID) || !externalURLTokenPattern.MatchString(ownerID) {
			return facebookURLRef{}, false
		}
		ref := facebookURLRef{kind: "post", objectID: storyID}
		setFacebookOwner(&ref, ownerID)
		return ref, true
	case "photo", "photo.php":
		return extractFacebookMediaQueryRef(u.query, "fbid")
	case "watch", "video.php":
		return extractFacebookMediaQueryRef(u.query, "v")
	default:
		if pageID, postID, ok := strings.Cut(seg, "_"); ok &&
			numericContent.MatchString(pageID) && externalURLTokenPattern.MatchString(postID) {
			return facebookURLRef{kind: "post", pageID: pageID, objectID: postID}, true
		}
	}
	return facebookURLRef{}, false
}

func extractFacebookMediaQueryRef(q url.Values, param string) (facebookURLRef, bool) {
	id, ok := singleQueryValue(q, param)
	if !ok || !externalURLTokenPattern.MatchString(id) {
		return facebookURLRef{}, false
	}
	ref := facebookURLRef{kind: "media", objectID: id}
	if _, hasOwner := q["id"]; hasOwner {
		ownerID, okOwner := singleQueryValue(q, "id")
		if !okOwner || !externalURLTokenPattern.MatchString(ownerID) {
			return facebookURLRef{}, false
		}
		setFacebookOwner(&ref, ownerID)
	}
	return ref, true
}

func extractFacebookMultiSegmentRef(segments []string) (facebookURLRef, bool) {
	switch len(segments) {
	case 2:
		if segments[0] == "reel" && externalURLTokenPattern.MatchString(segments[1]) {
			return facebookURLRef{kind: "media", objectID: segments[1]}, true
		}
	case 3:
		return extractFacebookThreeSegmentRef(segments)
	case 4:
		if (segments[1] == "videos" || segments[1] == "photos") && externalURLTokenPattern.MatchString(segments[3]) {
			ref := facebookURLRef{kind: "media", objectID: segments[3]}
			setFacebookOwner(&ref, segments[0])
			return ref, true
		}
	case 5:
		if segments[0] == "pages" && segments[3] == "posts" &&
			numericContent.MatchString(segments[2]) && externalURLTokenPattern.MatchString(segments[4]) {
			return facebookURLRef{kind: "post", pageID: segments[2], objectID: segments[4]}, true
		}
	}
	return facebookURLRef{}, false
}

func extractFacebookThreeSegmentRef(segments []string) (facebookURLRef, bool) {
	kind := ""
	switch segments[1] {
	case "posts":
		if externalURLTokenPattern.MatchString(segments[2]) {
			kind = "post"
		}
	case "videos":
		if externalURLTokenPattern.MatchString(segments[2]) {
			kind = "media"
		}
	case "photos":
		if numericContent.MatchString(segments[2]) {
			kind = "media"
		}
	}
	if kind == "" {
		return facebookURLRef{}, false
	}
	ref := facebookURLRef{kind: kind, objectID: segments[2]}
	setFacebookOwner(&ref, segments[0])
	return ref, true
}

func collectFacebookItemIdentity(item NativePostItem) facebookItemIdentity {
	ident := facebookItemIdentity{
		postIDs:  map[string]struct{}{},
		mediaIDs: map[string]struct{}{},
	}
	if pid := strings.TrimSpace(item.ProviderPostID); pid != "" {
		if pageID, postID, compound := strings.Cut(pid, "_"); compound && pageID != "" && postID != "" {
			ident.pageID = pageID
			ident.postIDs[postID] = struct{}{}
		} else {
			ident.postIDs[pid] = struct{}{}
			ident.mediaIDs[pid] = struct{}{}
		}
	}
	for _, alias := range item.IdentityAliases {
		if trimmed := strings.TrimSpace(alias); trimmed != "" {
			ident.mediaIDs[trimmed] = struct{}{}
		}
	}
	if itemURL, ok := parseExternalPostURL(string(item.ExternalURL)); ok {
		if itemRef, ok := extractFacebookRef(itemURL); ok {
			if ident.pageID == "" && itemRef.pageID != "" {
				ident.pageID = itemRef.pageID
			}
			if itemRef.pageSlug != "" {
				ident.pageSlug = itemRef.pageSlug
			}
			switch itemRef.kind {
			case "post":
				ident.postIDs[itemRef.objectID] = struct{}{}
			case "media":
				ident.mediaIDs[itemRef.objectID] = struct{}{}
			case "short":
				ident.short = itemRef.shortToken
			}
		}
	}
	return ident
}

func matchFacebookExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	target, ok := extractFacebookRef(parsed)
	if !ok {
		return false
	}
	ident := collectFacebookItemIdentity(item)
	if target.kind == "short" {
		return ident.short != "" && target.shortToken == ident.short
	}
	if target.pageID != "" && ident.pageID != "" && target.pageID != ident.pageID {
		return false
	}
	if target.pageSlug != "" && ident.pageSlug != "" && target.pageSlug != ident.pageSlug {
		return false
	}
	if target.kind == "post" {
		_, matched := ident.postIDs[target.objectID]
		return matched
	}
	if _, matched := ident.mediaIDs[target.objectID]; matched {
		return true
	}
	_, matched := ident.postIDs[target.objectID]
	return matched
}

// --- LinkedIn ---

func isLinkedInHost(host string) bool {
	switch host {
	case "linkedin.com", "www.linkedin.com", "m.linkedin.com", "mobile.linkedin.com":
		return true
	}
	if sub, ok := strings.CutSuffix(host, ".linkedin.com"); ok {
		_, allowed := externalURLCountryDomain[sub]
		return allowed
	}
	return false
}

func extractLinkedInURN(u *parsedExternalURL) string {
	if u == nil || u.port != "" || !isLinkedInHost(u.host) {
		return ""
	}
	return extractLinkedInPathURN(u.segments)
}

func extractLinkedInPathURN(segments []string) string {
	switch len(segments) {
	case 2:
		if segments[0] == "posts" {
			if match := linkedinPostSlugPattern.FindStringSubmatch(segments[1]); len(match) == 3 {
				return "urn:li:" + match[1] + ":" + match[2]
			}
		}
	case 3:
		if segments[0] == "feed" && segments[1] == "update" && linkedinURNPattern.MatchString(segments[2]) {
			return segments[2]
		}
	case 4:
		if segments[0] == "embed" && segments[1] == "feed" && segments[2] == "update" && linkedinURNPattern.MatchString(segments[3]) {
			return segments[3]
		}
	}
	return ""
}

func matchLinkedInExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	return matchByExtractedID(parsed, item, extractLinkedInURN)
}

// --- Bluesky ---

type blueskyURLRef struct {
	actor string
	rkey  string
}

func extractBlueskyRef(u *parsedExternalURL) (blueskyURLRef, bool) {
	if u == nil || u.port != "" {
		return blueskyURLRef{}, false
	}
	if u.host != "bsky.app" && u.host != "www.bsky.app" {
		return blueskyURLRef{}, false
	}
	if len(u.segments) == 4 && u.segments[0] == "profile" && u.segments[2] == "post" &&
		u.segments[1] != "" && externalURLRkeyPattern.MatchString(u.segments[3]) {
		return blueskyURLRef{
			actor: strings.ToLower(u.segments[1]),
			rkey:  u.segments[3],
		}, true
	}
	return blueskyURLRef{}, false
}

func extractBlueskyATURI(raw string) (did, rkey string, ok bool) {
	uri := blueskyExternalURI(raw)
	if !strings.HasPrefix(uri, "at://") {
		return "", "", false
	}
	parts := strings.Split(strings.TrimPrefix(uri, "at://"), "/")
	if len(parts) != 3 || parts[1] != "app.bsky.feed.post" || parts[0] == "" || !externalURLRkeyPattern.MatchString(parts[2]) {
		return "", "", false
	}
	return strings.ToLower(parts[0]), parts[2], true
}

func matchBlueskyExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	target, ok := extractBlueskyRef(parsed)
	if !ok {
		return false
	}
	actors := map[string]struct{}{}
	rkeys := map[string]struct{}{}
	if did, rkey, ok := extractBlueskyATURI(item.ProviderPostID); ok {
		actors[did] = struct{}{}
		rkeys[rkey] = struct{}{}
	}
	if itemURL, ok := parseExternalPostURL(string(item.ExternalURL)); ok {
		if itemRef, ok := extractBlueskyRef(itemURL); ok {
			actors[itemRef.actor] = struct{}{}
			rkeys[itemRef.rkey] = struct{}{}
		}
	}
	_, actorMatch := actors[target.actor]
	_, rkeyMatch := rkeys[target.rkey]
	return actorMatch && rkeyMatch
}

// --- Mastodon & Pixelfed ---

type fediverseStatusRef struct {
	username string
	id       string
}

func matchFediverseStatusURL(
	parsed *parsedExternalURL,
	item NativePostItem,
	extract func(*parsedExternalURL) (fediverseStatusRef, bool),
) bool {
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	if !ok || !sameInstanceOrigin(parsed, itemURL) {
		return false
	}
	target, ok := extract(parsed)
	if !ok {
		return false
	}
	ids := collectItemStrings(item.ProviderPostID)
	var itemUser string
	if itemRef, ok := extract(itemURL); ok {
		ids[itemRef.id] = struct{}{}
		itemUser = itemRef.username
	}
	if _, matched := ids[target.id]; !matched {
		return false
	}
	return itemUser == "" || target.username == "" || itemUser == target.username
}

func extractCommonFediverseRef(segments []string) (fediverseStatusRef, bool) {
	if len(segments) == 2 && safeContentID.MatchString(segments[1]) {
		if user, ok := extractAtHandle(segments[0]); ok {
			return fediverseStatusRef{username: user, id: segments[1]}, true
		}
	}
	if len(segments) == 4 && segments[0] == "users" && segments[1] != "" && segments[2] == "statuses" && safeContentID.MatchString(segments[3]) {
		return fediverseStatusRef{username: strings.ToLower(segments[1]), id: segments[3]}, true
	}
	return fediverseStatusRef{}, false
}

func extractMastodonRef(u *parsedExternalURL) (fediverseStatusRef, bool) {
	if u == nil {
		return fediverseStatusRef{}, false
	}
	if ref, ok := extractCommonFediverseRef(u.segments); ok {
		return ref, true
	}
	if len(u.segments) != 3 || !safeContentID.MatchString(u.segments[2]) {
		return fediverseStatusRef{}, false
	}
	if u.segments[0] == "web" && u.segments[1] == "statuses" {
		return fediverseStatusRef{id: u.segments[2]}, true
	}
	if u.segments[0] == "deck" {
		if user, ok := extractAtHandle(u.segments[1]); ok {
			return fediverseStatusRef{username: user, id: u.segments[2]}, true
		}
	}
	return fediverseStatusRef{}, false
}

func matchMastodonExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	return matchFediverseStatusURL(parsed, item, extractMastodonRef)
}

func extractPixelfedRef(u *parsedExternalURL) (fediverseStatusRef, bool) {
	if u == nil {
		return fediverseStatusRef{}, false
	}
	if ref, ok := extractCommonFediverseRef(u.segments); ok {
		return ref, true
	}
	if len(u.segments) == 3 && u.segments[0] == "p" && u.segments[1] != "" && safeContentID.MatchString(u.segments[2]) {
		return fediverseStatusRef{username: strings.ToLower(u.segments[1]), id: u.segments[2]}, true
	}
	if len(u.segments) == 4 && u.segments[0] == "i" && u.segments[1] == "web" && u.segments[2] == "post" && safeContentID.MatchString(u.segments[3]) {
		return fediverseStatusRef{id: u.segments[3]}, true
	}
	return fediverseStatusRef{}, false
}

func matchPixelfedExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	return matchFediverseStatusURL(parsed, item, extractPixelfedRef)
}

// --- PeerTube ---

func extractPeerTubeVideoRef(u *parsedExternalURL) string {
	if u == nil {
		return ""
	}
	switch len(u.segments) {
	case 2:
		if u.segments[0] == "w" && externalURLTokenPattern.MatchString(u.segments[1]) {
			return u.segments[1]
		}
	case 3:
		if u.segments[0] == "videos" && (u.segments[1] == "watch" || u.segments[1] == "embed") &&
			externalURLTokenPattern.MatchString(u.segments[2]) {
			return u.segments[2]
		}
	}
	return ""
}

func matchPeerTubeExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	if !ok || !sameInstanceOrigin(parsed, itemURL) {
		return false
	}
	targetRef := extractPeerTubeVideoRef(parsed)
	if targetRef == "" {
		return false
	}
	refs := collectItemStrings(item.ProviderPostID)
	for _, alias := range item.IdentityAliases {
		if trimmed := strings.TrimSpace(alias); trimmed != "" {
			refs[trimmed] = struct{}{}
		}
	}
	if itemRef := extractPeerTubeVideoRef(itemURL); itemRef != "" {
		refs[itemRef] = struct{}{}
	}
	if _, matched := refs[targetRef]; matched {
		return true
	}
	if hexUUIDPattern.MatchString(targetRef) {
		for candidate := range refs {
			if hexUUIDPattern.MatchString(candidate) && strings.EqualFold(candidate, targetRef) {
				return true
			}
		}
	}
	return false
}

// --- Lemmy & PieFed ---

func extractCommunityPostID(u *parsedExternalURL) string {
	if u == nil {
		return ""
	}
	if len(u.segments) == 2 && u.segments[0] == "post" && numericContent.MatchString(u.segments[1]) {
		return u.segments[1]
	}
	return ""
}

func matchCommunityExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	if !ok || !sameInstanceOrigin(parsed, itemURL) {
		return false
	}
	return matchByExtractedID(parsed, item, extractCommunityPostID)
}

// --- Pinterest ---

func isPinterestHost(host string) bool {
	trimmed := strings.TrimPrefix(strings.TrimPrefix(host, "www."), "m.")
	if _, ok := pinterestRegionalHosts[trimmed]; ok {
		return true
	}
	if sub, ok := strings.CutSuffix(host, ".pinterest.com"); ok {
		_, allowed := externalURLCountryDomain[sub]
		return allowed
	}
	return false
}

func extractPinterestPinID(u *parsedExternalURL) string {
	if u == nil || u.port != "" || !isPinterestHost(u.host) {
		return ""
	}
	if len(u.segments) != 2 || u.segments[0] != "pin" {
		return ""
	}
	seg := u.segments[1]
	if idx := strings.LastIndex(seg, "--"); idx >= 0 {
		if idx == 0 {
			return ""
		}
		candidate := seg[idx+2:]
		if numericContent.MatchString(candidate) {
			return candidate
		}
		return ""
	}
	if pinterestProviderID.MatchString(seg) {
		return seg
	}
	return ""
}

func matchPinterestExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	if parsed.port != "" {
		return false
	}
	if parsed.host == "pin.it" || parsed.host == "www.pin.it" {
		return matchExactShortlink(parsed, item)
	}
	return matchByExtractedID(parsed, item, extractPinterestPinID)
}

// --- Google Business Profile ---

func normalizeGoogleBusinessHost(host string) (string, bool) {
	if _, ok := googleBusinessAllowedHosts[host]; !ok {
		return "", false
	}
	if host == "www.google.com" {
		return "google.com", true
	}
	return host, true
}

func filterGoogleBusinessIdentityQuery(q url.Values) url.Values {
	filtered := make(url.Values, len(q))
	for key, values := range q {
		lower := strings.ToLower(key)
		if strings.HasPrefix(lower, "utm_") {
			continue
		}
		if _, drop := googleBusinessTrackingParams[lower]; drop {
			continue
		}
		copied := make([]string, len(values))
		copy(copied, values)
		slices.Sort(copied)
		filtered[key] = copied
	}
	return filtered
}

func matchGoogleBusinessExternalURL(parsed *parsedExternalURL, item NativePostItem) bool {
	if parsed.port != "" {
		return false
	}
	targetHost, ok := normalizeGoogleBusinessHost(parsed.host)
	if !ok {
		return false
	}
	itemURL, ok := parseExternalPostURL(string(item.ExternalURL))
	if !ok || itemURL.port != "" {
		return false
	}
	itemHost, ok := normalizeGoogleBusinessHost(itemURL.host)
	if !ok || targetHost != itemHost {
		return false
	}
	if !slices.Equal(parsed.segments, itemURL.segments) {
		return false
	}
	targetQuery := filterGoogleBusinessIdentityQuery(parsed.query)
	itemQuery := filterGoogleBusinessIdentityQuery(itemURL.query)
	if len(targetQuery) != len(itemQuery) {
		return false
	}
	for key, wantVals := range itemQuery {
		gotVals, exists := targetQuery[key]
		if !exists || !slices.Equal(gotVals, wantVals) {
			return false
		}
	}
	return true
}
