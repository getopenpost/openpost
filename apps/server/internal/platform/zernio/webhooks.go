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
	webhookReplayWindowSeconds int64 = 300
	maxWebhookSignatureTokens        = 16
	maxSafeHTTPSURLLength            = 2048
)

var (
	ErrInvalidWebhookSignature   = errors.New("invalid Zernio webhook signature")
	ErrWebhookTimestampExpired   = errors.New("Zernio webhook timestamp outside replay window")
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
	if webhookID == "" || strings.ContainsAny(webhookID, ". \t\r\n") || webhookTimestamp == "" || strings.TrimSpace(signatureHeader) == "" {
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
	if !matched {
		return ErrInvalidWebhookSignature
	}
	return nil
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
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if host == "" || strings.HasPrefix(host, ".") || strings.Contains(host, "..") || strings.Contains(host, ":") ||
		net.ParseIP(host) != nil || !strings.Contains(host, ".") {
		return ""
	}
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return ""
	}
	out := u.String()
	if len(out) > maxSafeHTTPSURLLength {
		return ""
	}
	return out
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
	var envelope webhookEnvelope
	if err := json.Unmarshal(rawBody, &envelope); err != nil {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}
	if envelope.APIVersion == nil || *envelope.APIVersion != 2 {
		return WebhookCommentEvent{}, false, ErrUnsupportedWebhookVersion
	}
	if strings.TrimSpace(envelope.ID) == "" || strings.TrimSpace(envelope.Type) == "" {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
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
	default:
		return base, false, nil
	}

	if envelope.Data == nil || len(envelope.Data.Object) == 0 {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}
	var obj webhookCommentObject
	if err := json.Unmarshal(envelope.Data.Object, &obj); err != nil {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}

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
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}

	rawPlatform, ok := consistentValue(obj.Platform, objAcctPlat, dataAcctPlat, envAcctPlat)
	if !ok {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}
	localNet := ""
	if rawPlatform != "" {
		localNet = localNetwork(rawPlatform)
		if localNet == "" {
			return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
		}
	} else if envelope.Type != "comment.deleted" {
		return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
	}

	var postObjID, postObjPlatformPostID, postObjExcerpt, postObjURL string
	var postObjIsLive bool
	if obj.Post != nil {
		postObjID = obj.Post.ID
		postObjPlatformPostID = obj.Post.PlatformPostID
		postObjExcerpt = textutil.FirstNonEmptyRaw(obj.Post.Content, obj.Post.Excerpt, obj.Post.Text)
		postObjURL = textutil.FirstNonEmpty(obj.Post.Permalink, obj.Post.URL, obj.Post.PlatformPostURL)
		postObjIsLive = obj.Post.IsLive
	}
	explicitPostID := firstNonEmptyExact(obj.PlatformPostID, obj.PostID, postObjPlatformPostID, postObjID)

	zernioAccountID, postID, fullCommentID, err := resolveWebhookCommentIdentity(obj.ID, obj.CommentID, explicitAccountID, explicitPostID)
	if err != nil {
		return WebhookCommentEvent{}, false, err
	}

	prefix := zernioAccountID + ":" + postID + ":"
	parentID := firstNonEmptyExact(obj.ParentID, obj.ParentCommentID)
	if parentID != "" {
		if !strings.HasPrefix(parentID, prefix) || len(parentID) <= len(prefix) || !compositeID.MatchString(parentID) || parentID == fullCommentID {
			return WebhookCommentEvent{}, false, ErrInvalidWebhookPayload
		}
	}

	liked := false
	likeStateKnown := false
	if obj.IsLiked != nil {
		liked = *obj.IsLiked
		likeStateKnown = true
	} else if obj.Liked != nil {
		liked = *obj.Liked
		likeStateKnown = true
	}

	event := base
	event.Truncated = event.Truncated || obj.Truncated || obj.DataTruncated
	event.ZernioAccountID = zernioAccountID
	event.Platform = localNet
	event.PostID = postID
	event.PostExcerpt = textutil.FirstNonEmptyRaw(postObjExcerpt, obj.PostExcerpt)
	event.PostURL = safePermalink(localNet, textutil.FirstNonEmpty(postObjURL, obj.PostURL, obj.Permalink))
	event.IsLive = obj.IsLive || postObjIsLive
	event.IsDarkPostAd = obj.IsDarkPostAd || (obj.Ad != nil && obj.Ad.IsDarkPost)
	event.Comment = platform.Comment{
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
		Deleted:         envelope.Type == "comment.deleted" || obj.IsDeleted || obj.Deleted,
		IsOurs:          obj.From.IsOwner || obj.From.IsOurs || obj.From.IsOwnAccount || obj.Author.IsOwner || obj.Author.IsOurs || obj.Author.IsOwnAccount || obj.IsOwner || obj.IsOwnAccount,
		Hidden:          obj.IsHidden || obj.Hidden,
		CanReply:        obj.CanReply,
		CanHide:         obj.CanHide,
		CanDelete:       obj.CanDelete,
		CanLike:         obj.CanLike,
		CanUnlike:       obj.CanLike,
		Liked:           liked,
		LikeStateKnown:  likeStateKnown,
	}
	return event, true, nil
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
	candidate := rawID
	if candidate == "" {
		candidate = rawCommentID
	}
	if candidate == "" {
		return "", "", "", ErrInvalidWebhookPayload
	}

	if explicitAccountID != "" && explicitPostID != "" {
		prefix := explicitAccountID + ":" + explicitPostID + ":"
		if !strings.HasPrefix(candidate, prefix) {
			if !strings.Contains(candidate, ":") || strings.HasPrefix(candidate, "at://") || strings.HasPrefix(candidate, "urn:") {
				candidate = prefix + candidate
			} else {
				return "", "", "", ErrInvalidWebhookPayload
			}
		}
	}

	if strings.HasSuffix(candidate, ":") {
		return "", "", "", ErrInvalidWebhookPayload
	}

	idAccount, rest, hasColon := strings.Cut(candidate, ":")
	if !hasColon || idAccount == "" || rest == "" {
		return "", "", "", ErrInvalidWebhookPayload
	}
	if explicitAccountID != "" && explicitAccountID != idAccount {
		return "", "", "", ErrInvalidWebhookPayload
	}
	accountID = idAccount
	if !identifier.MatchString(accountID) {
		return "", "", "", ErrInvalidWebhookPayload
	}

	if explicitPostID != "" {
		postID = explicitPostID
		prefix := accountID + ":" + postID + ":"
		if !strings.HasPrefix(candidate, prefix) || len(candidate) <= len(prefix) {
			return "", "", "", ErrInvalidWebhookPayload
		}
	} else {
		p, _, ok := parseCompositeRest(rest)
		if !ok {
			return "", "", "", ErrInvalidWebhookPayload
		}
		postID = p
	}

	if !socialIdentifier.MatchString(postID) || !compositeID.MatchString(candidate) {
		return "", "", "", ErrInvalidWebhookPayload
	}
	prefix := accountID + ":" + postID + ":"
	if !strings.HasPrefix(candidate, prefix) || len(candidate) <= len(prefix) {
		return "", "", "", ErrInvalidWebhookPayload
	}
	return accountID, postID, candidate, nil
}
