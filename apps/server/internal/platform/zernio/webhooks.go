package zernio

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/textutil"
)

const (
	webhookReplayWindowSeconds = 300
	maxWebhookSignatureTokens  = 16
	maxSafeHTTPSURLLength      = 2048
)

var (
	ErrInvalidWebhookSignature   = errors.New("invalid Zernio webhook signature")
	ErrWebhookTimestampExpired   = errors.New("zernio webhook timestamp outside replay window")
	ErrUnsupportedWebhookVersion = errors.New("unsupported Zernio webhook apiVersion")
	ErrInvalidWebhookPayload     = errors.New("invalid Zernio webhook payload")
)

// WebhookCommentEvent is a verified, normalized Zernio v2 comment event.
type WebhookCommentEvent struct {
	EventID         string
	Type            string
	Test            bool
	Truncated       bool
	ZernioAccountID string
	Platform        string
	PostID          string
	PostExcerpt     string
	PostURL         string
	IsLive          bool
	IsDarkPostAd    bool
	Comment         platform.Comment
}

func webhookSigningKey(secret string) ([]byte, error) {
	if strings.TrimSpace(secret) == "" {
		return nil, ErrInvalidWebhookSignature
	}
	if encoded, ok := strings.CutPrefix(secret, "whsec_"); ok {
		if encoded == "" || strings.ContainsAny(encoded, " \t\r\n") || strings.TrimRight(encoded, "=") == "" {
			return nil, ErrInvalidWebhookSignature
		}
		decoded, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			decoded, err = base64.RawStdEncoding.DecodeString(encoded)
		}
		if err != nil || len(decoded) == 0 {
			return nil, ErrInvalidWebhookSignature
		}
		return decoded, nil
	}
	return []byte(secret), nil
}

// VerifyWebhookSignature validates a Zernio v2 Standard Webhooks signature over
// the exact raw request bytes within a ±300-second replay window.
func VerifyWebhookSignature(secret, webhookID, webhookTimestamp, signatureHeader string, rawBody []byte, now time.Time) error {
	key, err := webhookSigningKey(secret)
	if err != nil {
		return ErrInvalidWebhookSignature
	}
	if webhookID == "" || strings.ContainsAny(webhookID, ". \t\r\n") || strings.TrimSpace(signatureHeader) == "" {
		return ErrInvalidWebhookSignature
	}
	if err := validateWebhookTimestamp(webhookTimestamp, now); err != nil {
		return err
	}

	tokens := strings.Fields(signatureHeader)
	if len(tokens) == 0 || len(tokens) > maxWebhookSignatureTokens {
		return ErrInvalidWebhookSignature
	}

	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(webhookID))
	mac.Write([]byte{'.'})
	mac.Write([]byte(webhookTimestamp))
	mac.Write([]byte{'.'})
	mac.Write(rawBody)
	expected := mac.Sum(nil)

	if !matchesWebhookSignature(tokens, expected) {
		return ErrInvalidWebhookSignature
	}
	return nil
}

func validateWebhookTimestamp(webhookTimestamp string, now time.Time) error {
	if webhookTimestamp == "" {
		return ErrInvalidWebhookSignature
	}
	ts, err := strconv.ParseInt(webhookTimestamp, 10, 64)
	if err != nil || ts <= 0 || strconv.FormatInt(ts, 10) != webhookTimestamp {
		return ErrInvalidWebhookSignature
	}
	if now.IsZero() {
		now = time.Now()
	}
	nowUnix := now.Unix()
	if ts < nowUnix-webhookReplayWindowSeconds || ts > nowUnix+webhookReplayWindowSeconds {
		return ErrWebhookTimestampExpired
	}
	return nil
}

func matchesWebhookSignature(tokens []string, expected []byte) bool {
	matched := false
	for _, token := range tokens {
		version, encodedSig, ok := strings.Cut(token, ",")
		if !ok || version != "v1" || encodedSig == "" {
			continue
		}
		sig, err := base64.StdEncoding.DecodeString(encodedSig)
		if err != nil {
			continue
		}
		if hmac.Equal(sig, expected) {
			matched = true
		}
	}
	return matched
}

type webhookAccount struct {
	ID        string `json:"id"`
	AccountID string `json:"accountId"`
	Platform  string `json:"platform"`
}

type webhookEnvelope struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	APIVersion    *int            `json:"apiVersion"`
	Test          bool            `json:"test"`
	Truncated     bool            `json:"truncated"`
	DataTruncated bool            `json:"dataTruncated"`
	Account       *webhookAccount `json:"account"`
	Data          *struct {
		Truncated     bool            `json:"truncated"`
		DataTruncated bool            `json:"dataTruncated"`
		Account       *webhookAccount `json:"account"`
		Object        json.RawMessage `json:"object"`
	} `json:"data"`
}

type webhookAuthor struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Username       string `json:"username"`
	Handle         string `json:"handle"`
	AvatarURL      string `json:"avatarUrl"`
	ProfilePicture string `json:"profilePicture"`
	Avatar         string `json:"avatar"`
	Picture        string `json:"picture"`
	IsOwner        bool   `json:"isOwner"`
	IsOurs         bool   `json:"isOurs"`
	IsOwnAccount   bool   `json:"isOwnAccount"`
}

type webhookCommentObject struct {
	ID              string          `json:"id"`
	CommentID       string          `json:"commentId"`
	AccountID       string          `json:"accountId"`
	Platform        string          `json:"platform"`
	Account         *webhookAccount `json:"account"`
	PlatformPostID  string          `json:"platformPostId"`
	PostID          string          `json:"postId"`
	ParentID        string          `json:"parentId"`
	ParentCommentID string          `json:"parentCommentId"`
	Message         string          `json:"message"`
	Text            string          `json:"text"`
	CreatedTime     string          `json:"createdTime"`
	CreatedAt       string          `json:"createdAt"`
	UpdatedAt       string          `json:"updatedAt"`
	UpdatedTime     string          `json:"updatedTime"`
	From            webhookAuthor   `json:"from"`
	Author          webhookAuthor   `json:"author"`
	IsOwner         bool            `json:"isOwner"`
	IsOwnAccount    bool            `json:"isOwnAccount"`
	CanReply        bool            `json:"canReply"`
	CanDelete       bool            `json:"canDelete"`
	CanHide         bool            `json:"canHide"`
	CanLike         bool            `json:"canLike"`
	IsHidden        bool            `json:"isHidden"`
	Hidden          bool            `json:"hidden"`
	IsLiked         *bool           `json:"isLiked"`
	Liked           *bool           `json:"liked"`
	IsDeleted       bool            `json:"isDeleted"`
	Deleted         bool            `json:"deleted"`
	IsLive          bool            `json:"isLive"`
	IsDarkPostAd    bool            `json:"isDarkPostAd"`
	Truncated       bool            `json:"truncated"`
	DataTruncated   bool            `json:"dataTruncated"`
	PostExcerpt     string          `json:"postExcerpt"`
	PostURL         string          `json:"postUrl"`
	Permalink       string          `json:"permalink"`
	Ad              *struct {
		IsDarkPost bool `json:"isDarkPost"`
	} `json:"ad"`
	Post *struct {
		ID              string `json:"id"`
		PlatformPostID  string `json:"platformPostId"`
		Content         string `json:"content"`
		Excerpt         string `json:"excerpt"`
		Text            string `json:"text"`
		Permalink       string `json:"permalink"`
		URL             string `json:"url"`
		PlatformPostURL string `json:"platformPostUrl"`
		IsLive          bool   `json:"isLive"`
	} `json:"post"`
}

func safeHTTPSURL(raw string) string {
	if len(raw) > maxSafeHTTPSURLLength {
		return ""
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxSafeHTTPSURLLength {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Fragment != "" || u.Port() != "" || strings.HasSuffix(u.Host, ":") {
		return ""
	}
	if !isSafePublicHostname(u.Hostname()) {
		return ""
	}
	out := u.String()
	if len(out) > maxSafeHTTPSURLLength {
		return ""
	}
	return out
}

func isSafePublicHostname(rawHost string) bool {
	host := strings.ToLower(strings.TrimSuffix(rawHost, "."))
	if host == "" || strings.HasPrefix(host, ".") || strings.Contains(host, "..") || strings.Contains(host, ":") ||
		net.ParseIP(host) != nil || !strings.Contains(host, ".") {
		return false
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return false
	}
	return true
}

func consistentValue(values ...string) (string, bool) {
	resolved := ""
	for _, value := range values {
		if value == "" {
			continue
		}
		if resolved != "" && resolved != value {
			return "", false
		}
		resolved = value
	}
	return resolved, true
}

func accountIDFields(acct *webhookAccount) (id, altID, plat string) {
	if acct == nil {
		return "", "", ""
	}
	return acct.ID, acct.AccountID, acct.Platform
}

func firstNonEmptyExact(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// ParseWebhookCommentEvent decodes a Zernio v2 webhook envelope.
// Non-comment v2 event types (such as webhook.test, post.published, or
// message.received) return (event, false, nil) so callers can acknowledge and
// ignore them cleanly. Envelopes with apiVersion != 2 are rejected.
func ParseWebhookCommentEvent(rawBody []byte) (WebhookCommentEvent, bool, error) {
	base, envelope, isComment, err := decodeWebhookCommentEnvelope(rawBody)
	if err != nil || !isComment {
		return base, false, err
	}

	if envelope.Data == nil || len(envelope.Data.Object) == 0 {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}
	var obj webhookCommentObject
	if err := json.Unmarshal(envelope.Data.Object, &obj); err != nil {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}

	explicitAccountID, localNet, err := resolveWebhookAccountAndPlatform(envelope, &obj)
	if err != nil {
		return WebhookCommentEvent{}, false, err
	}

	explicitPostID, postExcerpt, postURL, postIsLive := extractWebhookPostFields(&obj)
	zernioAccountID, postID, fullCommentID, err := resolveWebhookCommentIdentity(obj.ID, obj.CommentID, explicitAccountID, explicitPostID)
	if err != nil {
		return WebhookCommentEvent{}, false, err
	}

	prefix := zernioAccountID + ":" + postID + ":"
	parentID := firstNonEmptyExact(obj.ParentID, obj.ParentCommentID)
	if parentID != "" && !validCommentParentID(prefix, fullCommentID, parentID) {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}

	event := base
	event.Truncated = event.Truncated || obj.Truncated || obj.DataTruncated
	event.ZernioAccountID = zernioAccountID
	event.Platform = localNet
	event.PostID = postID
	event.PostExcerpt = postExcerpt
	event.PostURL = safePermalink(localNet, postURL)
	event.IsLive = obj.IsLive || postIsLive
	event.IsDarkPostAd = obj.IsDarkPostAd || (obj.Ad != nil && obj.Ad.IsDarkPost)
	event.Comment = buildWebhookPlatformComment(envelope.Type, &obj, postID, fullCommentID, parentID)
	return event, true, nil
}

func decodeWebhookCommentEnvelope(rawBody []byte) (WebhookCommentEvent, *webhookEnvelope, bool, error) {
	var envelope webhookEnvelope
	if err := json.Unmarshal(rawBody, &envelope); err != nil {
		return WebhookCommentEvent{}, nil, false, ErrInvalidWebhookPayload
	}
	if envelope.APIVersion == nil || *envelope.APIVersion != 2 {
		return WebhookCommentEvent{}, nil, false, ErrUnsupportedWebhookVersion
	}
	if strings.TrimSpace(envelope.ID) == "" || strings.TrimSpace(envelope.Type) == "" {
		return WebhookCommentEvent{}, nil, false, ErrInvalidWebhookPayload
	}

	base := WebhookCommentEvent{
		EventID:   envelope.ID,
		Type:      envelope.Type,
		Test:      envelope.Test,
		Truncated: envelope.Truncated || envelope.DataTruncated,
	}
	if envelope.Data != nil && (envelope.Data.Truncated || envelope.Data.DataTruncated) {
		base.Truncated = true
	}

	switch envelope.Type {
	case "comment.received", "comment.updated", "comment.deleted":
		return base, &envelope, true, nil
	default:
		return base, nil, false, nil
	}
}

func resolveWebhookAccountAndPlatform(envelope *webhookEnvelope, obj *webhookCommentObject) (string, string, error) {
	objAcctID, objAcctAltID, objAcctPlat := accountIDFields(obj.Account)
	dataAcctID, dataAcctAltID, dataAcctPlat := accountIDFields(envelope.Data.Account)
	envAcctID, envAcctAltID, envAcctPlat := accountIDFields(envelope.Account)

	explicitAccountID, ok := consistentValue(
		obj.AccountID,
		objAcctID, objAcctAltID,
		dataAcctID, dataAcctAltID,
		envAcctID, envAcctAltID,
	)
	if !ok {
		return "", "", ErrInvalidWebhookPayload
	}

	rawPlatform, ok := consistentValue(obj.Platform, objAcctPlat, dataAcctPlat, envAcctPlat)
	if !ok {
		return "", "", ErrInvalidWebhookPayload
	}
	if rawPlatform == "" {
		if envelope.Type != "comment.deleted" {
			return "", "", ErrInvalidWebhookPayload
		}
		return explicitAccountID, "", nil
	}
	localNet := localNetwork(rawPlatform)
	if localNet == "" {
		return "", "", ErrInvalidWebhookPayload
	}
	return explicitAccountID, localNet, nil
}

func extractWebhookPostFields(obj *webhookCommentObject) (explicitPostID, excerpt, rawURL string, isLive bool) {
	var postObjID, postObjPlatformPostID, postObjExcerpt, postObjURL string
	if obj.Post != nil {
		postObjID = obj.Post.ID
		postObjPlatformPostID = obj.Post.PlatformPostID
		postObjExcerpt = textutil.FirstNonEmptyRaw(obj.Post.Content, obj.Post.Excerpt, obj.Post.Text)
		postObjURL = textutil.FirstNonEmpty(obj.Post.Permalink, obj.Post.URL, obj.Post.PlatformPostURL)
		isLive = obj.Post.IsLive
	}
	explicitPostID = firstNonEmptyExact(obj.PlatformPostID, obj.PostID, postObjPlatformPostID, postObjID)
	excerpt = textutil.FirstNonEmptyRaw(postObjExcerpt, obj.PostExcerpt)
	rawURL = textutil.FirstNonEmpty(postObjURL, obj.PostURL, obj.Permalink)
	return explicitPostID, excerpt, rawURL, isLive
}

func buildWebhookPlatformComment(envelopeType string, obj *webhookCommentObject, postID, fullCommentID, parentID string) platform.Comment {
	liked, likeStateKnown := resolveWebhookLikeState(obj)
	return platform.Comment{
		ID:              fullCommentID,
		ParentID:        parentID,
		ConversationID:  postID,
		AuthorID:        firstNonEmptyExact(obj.From.ID, obj.Author.ID),
		AuthorName:      firstNonEmptyExact(obj.From.Name, obj.Author.Name),
		AuthorHandle:    firstNonEmptyExact(obj.From.Username, obj.From.Handle, obj.Author.Username, obj.Author.Handle),
		AuthorAvatarURL: safeHTTPSURL(textutil.FirstNonEmpty(obj.From.AvatarURL, obj.From.ProfilePicture, obj.From.Avatar, obj.From.Picture, obj.Author.AvatarURL, obj.Author.ProfilePicture, obj.Author.Avatar, obj.Author.Picture)),
		Text:            firstNonEmptyExact(obj.Message, obj.Text),
		CreatedAt:       firstNonEmptyExact(obj.CreatedTime, obj.CreatedAt),
		UpdatedAt:       firstNonEmptyExact(obj.UpdatedAt, obj.UpdatedTime),
		Deleted:         envelopeType == "comment.deleted" || obj.IsDeleted || obj.Deleted,
		IsOurs:          webhookCommentIsOurs(obj),
		Hidden:          obj.IsHidden || obj.Hidden,
		CanReply:        obj.CanReply,
		CanHide:         obj.CanHide,
		CanDelete:       obj.CanDelete,
		CanLike:         obj.CanLike,
		CanUnlike:       obj.CanLike,
		Liked:           liked,
		LikeStateKnown:  likeStateKnown,
	}
}

func resolveWebhookLikeState(obj *webhookCommentObject) (liked, known bool) {
	if obj.IsLiked != nil {
		return *obj.IsLiked, true
	}
	if obj.Liked != nil {
		return *obj.Liked, true
	}
	return false, false
}

func webhookAuthorIsOurs(a webhookAuthor) bool {
	return a.IsOwner || a.IsOurs || a.IsOwnAccount
}

func webhookCommentIsOurs(obj *webhookCommentObject) bool {
	return webhookAuthorIsOurs(obj.From) || webhookAuthorIsOurs(obj.Author) || obj.IsOwner || obj.IsOwnAccount
}

func parseCompositeRest(rest string) (postID, reply string, ok bool) {
	switch strings.Count(rest, ":") {
	case 0:
		return "", "", false
	case 1:
		p, r, split := strings.Cut(rest, ":")
		if !split || p == "" || r == "" {
			return "", "", false
		}
		return p, r, true
	default:
		loc := compositePostPrefix.FindStringIndex(rest)
		if loc == nil {
			return "", "", false
		}
		postID = rest[:loc[1]-1]
		reply = rest[loc[1]:]
		if postID == "" || reply == "" {
			return "", "", false
		}
		return postID, reply, true
	}
}

func resolveWebhookCommentIdentity(rawID, rawCommentID, explicitAccountID, explicitPostID string) (accountID, postID, fullID string, err error) {
	candidate, err := normalizeWebhookCommentCandidate(rawID, rawCommentID, explicitAccountID, explicitPostID)
	if err != nil {
		return "", "", "", err
	}

	idAccount, rest, hasColon := strings.Cut(candidate, ":")
	if !hasColon || idAccount == "" || rest == "" {
		return "", "", "", ErrInvalidWebhookPayload
	}
	if (explicitAccountID != "" && explicitAccountID != idAccount) || !identifier.MatchString(idAccount) {
		return "", "", "", ErrInvalidWebhookPayload
	}

	postID, err = resolveWebhookPostID(idAccount, candidate, rest, explicitPostID)
	if err != nil {
		return "", "", "", err
	}
	if !socialIdentifier.MatchString(postID) || !compositeID.MatchString(candidate) {
		return "", "", "", ErrInvalidWebhookPayload
	}
	prefix := idAccount + ":" + postID + ":"
	if !strings.HasPrefix(candidate, prefix) || len(candidate) <= len(prefix) {
		return "", "", "", ErrInvalidWebhookPayload
	}
	return idAccount, postID, candidate, nil
}

func normalizeWebhookCommentCandidate(rawID, rawCommentID, explicitAccountID, explicitPostID string) (string, error) {
	candidate := firstNonEmptyExact(rawID, rawCommentID)
	if candidate == "" {
		return "", ErrInvalidWebhookPayload
	}
	if explicitAccountID != "" && explicitPostID != "" {
		prefix := explicitAccountID + ":" + explicitPostID + ":"
		if !strings.HasPrefix(candidate, prefix) {
			if !strings.Contains(candidate, ":") || strings.HasPrefix(candidate, "at://") || strings.HasPrefix(candidate, "urn:") {
				candidate = prefix + candidate
			} else {
				return "", ErrInvalidWebhookPayload
			}
		}
	}
	if strings.HasSuffix(candidate, ":") {
		return "", ErrInvalidWebhookPayload
	}
	return candidate, nil
}

func resolveWebhookPostID(accountID, candidate, rest, explicitPostID string) (string, error) {
	if explicitPostID != "" {
		prefix := accountID + ":" + explicitPostID + ":"
		if !strings.HasPrefix(candidate, prefix) || len(candidate) <= len(prefix) {
			return "", ErrInvalidWebhookPayload
		}
		return explicitPostID, nil
	}
	postID, _, ok := parseCompositeRest(rest)
	if !ok {
		return "", ErrInvalidWebhookPayload
	}
	return postID, nil
}
