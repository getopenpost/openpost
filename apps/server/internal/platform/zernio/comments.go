package zernio

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/platform"
)

// ErrCommentThreadTruncated signals that ListComments hit its bounded page
// budget after collecting at least one comment. Callers receive the partial
// comments alongside this sentinel so huge threads stay distinguishable from
// transport or protocol errors.
var ErrCommentThreadTruncated = platform.ErrCommentThreadTruncated

type commentPageBudgetKey struct{}

// WithCommentPageBudget attaches a per-page budget reservation callback to ctx.
// ListComments invokes it before every HTTP page request after the first
// (callers are expected to meter the initial request before calling
// ListComments). Returning (false, nil) stops pagination cleanly as
// ErrCommentThreadTruncated.
func WithCommentPageBudget(ctx context.Context, reserve func() (bool, error)) context.Context {
	if reserve == nil {
		return ctx
	}
	return context.WithValue(ctx, commentPageBudgetKey{}, reserve)
}

// ReserveCommentPage invokes the per-page budget callback attached to ctx via
// WithCommentPageBudget, returning (true, nil) when no callback is present.
func ReserveCommentPage(ctx context.Context) (bool, error) {
	if ctx == nil {
		return true, nil
	}
	reserve, _ := ctx.Value(commentPageBudgetKey{}).(func() (bool, error))
	if reserve == nil {
		return true, nil
	}
	return reserve()
}

type CommentedPost struct {
	ID           string
	AccountID    string
	Platform     string
	Content      string
	Permalink    string
	CreatedTime  time.Time
	CommentCount int
}

type CommentedPostsPage struct {
	Posts      []CommentedPost
	NextCursor string
	HasMore    bool
}

type commentedPost struct {
	ID, AccountID, Platform, Content, Permalink string
	CreatedTime                                 json.RawMessage
	CommentCount                                int
	IsAd                                        bool
}

func parseLenientTimestamp(raw json.RawMessage) time.Time {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return time.Time{}
	}
	var s string
	if err := json.Unmarshal(trimmed, &s); err == nil {
		s = strings.TrimSpace(s)
		if s == "" {
			return time.Time{}
		}
		if parsed, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return parsed.UTC()
		}
		if parsed, err := time.Parse("2006-01-02T15:04:05.999999999-0700", s); err == nil {
			return parsed.UTC()
		}
		return parseUnixTimestamp(s)
	}
	return parseUnixTimestamp(string(trimmed))
}

func parseUnixTimestamp(raw string) time.Time {
	if n, err := strconv.ParseInt(raw, 10, 64); err == nil {
		switch {
		case n <= 0 || n >= 1e15:
			return time.Time{}
		case n >= 1e11:
			return time.UnixMilli(n).UTC()
		default:
			return time.Unix(n, 0).UTC()
		}
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) || f <= 0 || f >= 1e15 {
		return time.Time{}
	}
	if f >= 1e11 {
		return time.UnixMilli(int64(math.Round(f))).UTC()
	}
	sec, frac := math.Modf(f)
	return time.Unix(int64(sec), int64(math.Round(frac*1e9))).UTC()
}

func safePermalink(network, raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host == "" || u.Port() != "" {
		return ""
	}
	host := strings.ToLower(u.Host)
	if !slices.Contains(permalinkHosts[network], strings.TrimPrefix(host, "www.")) {
		return ""
	}
	query := url.Values{}
	if network == "youtube" || network == "facebook" {
		for _, k := range []string{"v", "story_fbid", "id", "fbid"} {
			if v := u.Query().Get(k); identifier.MatchString(v) {
				query.Set(k, v)
			}
		}
	}
	u.RawQuery, u.Fragment, u.ForceQuery = query.Encode(), "", false
	return u.String()
}

func (f *Features) ListCommentedPosts(ctx context.Context, since time.Time, cursor string) (CommentedPostsPage, error) {
	if !f.EngagementSupport().Enabled {
		return CommentedPostsPage{}, ErrForbidden
	}
	if len(cursor) > 4096 {
		return CommentedPostsPage{}, errRequest
	}
	// Always pass platform alongside accountId so Meta ad rows
	// ({adId}:{placement}) are never included in commented-post discovery.
	q := url.Values{
		"accountId":   {f.account},
		"platform":    {f.network},
		"minComments": {"1"},
		"view":        {"summary"},
		"limit":       {"50"},
	}
	if !since.IsZero() {
		q.Set("since", since.UTC().Format(time.RFC3339))
	}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	var page struct {
		Data       []commentedPost
		Pagination *pagination
		Meta       struct {
			AccountsFailed int
			FailedAccounts []json.RawMessage
		}
	}
	if err := f.get(ctx, "/comments/posts?"+q.Encode(), &page); err != nil {
		return CommentedPostsPage{}, readError(err)
	}
	// Even HTTP 200 may report that the queried account failed to sync.
	if page.Data == nil || page.Pagination == nil || !page.Pagination.valid(cursor) ||
		page.Meta.AccountsFailed < 0 || page.Meta.AccountsFailed > len(page.Meta.FailedAccounts) {
		return CommentedPostsPage{}, errResponse
	}
	if err := f.validateCommentedPostsFailedAccounts(page.Meta.FailedAccounts); err != nil {
		return CommentedPostsPage{}, err
	}
	return CommentedPostsPage{
		Posts:      f.projectCommentedPosts(page.Data),
		NextCursor: page.Pagination.NextCursor,
		HasMore:    page.Pagination.HasMore,
	}, nil
}

func (f *Features) validateCommentedPostsFailedAccounts(failedAccounts []json.RawMessage) error {
	for _, rawFailed := range failedAccounts {
		var failed struct {
			AccountID string `json:"accountId"`
		}
		if err := json.Unmarshal(rawFailed, &failed); err != nil || strings.TrimSpace(failed.AccountID) == "" || failed.AccountID == f.account {
			return errResponse
		}
	}
	return nil
}

func (f *Features) projectCommentedPosts(rows []commentedPost) []CommentedPost {
	localNet := localNetwork(f.network)
	posts := make([]CommentedPost, 0, len(rows))
	for _, row := range rows {
		if row.IsAd || !f.matches(row.AccountID, row.Platform) || !socialIdentifier.MatchString(row.ID) {
			continue
		}
		posts = append(posts, CommentedPost{
			ID:           row.ID,
			AccountID:    row.AccountID,
			Platform:     localNet,
			Content:      row.Content,
			Permalink:    safePermalink(localNet, row.Permalink),
			CreatedTime:  parseLenientTimestamp(row.CreatedTime),
			CommentCount: max(0, row.CommentCount),
		})
	}
	return posts
}

type comment struct {
	ID, Platform, ParentID, Message, CreatedTime string
	From                                         struct {
		ID, Name, Username string
		IsOwner            bool
	}
	CanReply, CanDelete, CanHide, CanLike, IsHidden, IsLiked bool
	RepliesHasMore                                           *bool
	Replies                                                  []comment
}

var (
	compositeID         = regexp.MustCompile(`^[a-zA-Z0-9_:./@+=~(),%-]{1,1000}$`)
	compositePostPrefix = regexp.MustCompile(`^(?:urn:li:(?:share|ugcPost|activity):[^:]+|at://did:[^/]+/[^:]+):`)
)

func (f *Features) commentID(id string) bool {
	if strings.HasSuffix(id, ":") || !compositeID.MatchString(id) {
		return false
	}
	rest, ok := strings.CutPrefix(id, f.account+":")
	if !ok || rest == "" {
		return false
	}
	if strings.HasPrefix(rest, "at://") || strings.HasPrefix(rest, "urn:li:") {
		loc := compositePostPrefix.FindStringIndex(rest)
		return loc != nil && loc[1] < len(rest)
	}
	post, reply, split := strings.Cut(rest, ":")
	return split && post != "" && reply != ""
}

func (f *Features) ListComments(ctx context.Context, _ string, account, post string) ([]platform.Comment, error) {
	if account != f.user || !f.EngagementSupport().Enabled || !socialIdentifier.MatchString(post) {
		return nil, ErrForbidden
	}
	if f.network == "tiktok" && platform.IsTikTokPublishReceipt(post) {
		return nil, platform.ErrUnsupportedCommentAction
	}
	thread := commentThread{features: f, post: post, seen: make(map[string]bool), budget: 32}
	if err := thread.list(ctx, ""); err != nil {
		return nil, err
	}
	if thread.truncated {
		if len(thread.items) > 0 {
			return thread.items, ErrCommentThreadTruncated
		}
		return nil, errResponse
	}
	return thread.items, nil
}

type commentThread struct {
	features     *Features
	post         string
	seen         map[string]bool
	items        []platform.Comment
	budget       int
	pagesFetched int
	truncated    bool
}

func (t *commentThread) list(ctx context.Context, parent string) error {
	q := url.Values{"accountId": {t.features.account}, "postId": {t.post}, "limit": {"100"}}
	if parent != "" {
		q.Set("parentCommentId", parent)
	}
	seenCursors := make(map[string]bool)
	for {
		allowed, err := t.reservePage(ctx)
		if err != nil || !allowed {
			return err
		}
		seenCursors[q.Get("cursor")] = true
		var page struct {
			Data       []comment
			Pagination *pagination
		}
		if err := t.features.get(ctx, "/comments?"+q.Encode(), &page); err != nil {
			return readError(err)
		}
		if page.Data == nil || page.Pagination == nil || !page.Pagination.valid(q.Get("cursor")) {
			return errResponse
		}
		var followUps []string
		for _, item := range page.Data {
			if err := t.collect(item, parent, &followUps); err != nil {
				return err
			}
		}
		if err := t.collectFollowUps(ctx, followUps); err != nil {
			return err
		}
		if t.truncated || !page.Pagination.HasMore {
			return nil
		}
		if seenCursors[page.Pagination.NextCursor] {
			return errResponse
		}
		q.Set("cursor", page.Pagination.NextCursor)
	}
}

func (t *commentThread) reservePage(ctx context.Context) (bool, error) {
	if t.budget <= 0 {
		t.truncated = true
		return false, nil
	}
	if t.pagesFetched > 0 {
		allowed, err := ReserveCommentPage(ctx)
		if err != nil {
			return false, err
		}
		if !allowed {
			t.truncated = true
			return false, nil
		}
	}
	t.budget--
	t.pagesFetched++
	return true, nil
}

func (t *commentThread) collectFollowUps(ctx context.Context, followUps []string) error {
	for _, replyParent := range followUps {
		if t.budget <= 0 || t.truncated {
			t.truncated = true
			return nil
		}
		if err := t.list(ctx, replyParent); err != nil {
			return err
		}
		if t.truncated {
			return nil
		}
	}
	return nil
}

func (t *commentThread) collect(item comment, parent string, followUps *[]string) error {
	f := t.features
	prefix := f.account + ":" + t.post + ":"
	if !f.validCommentItem(item, prefix, parent) {
		return errResponse
	}
	if t.seen[item.ID] {
		return nil
	}
	t.seen[item.ID] = true
	if item.ParentID != "" {
		if !validCommentParentID(prefix, item.ID, item.ParentID) {
			return errResponse
		}
		parent = item.ParentID
	}
	t.items = append(t.items, item.project(f.EngagementSupport(), t.post, parent))
	for _, child := range item.Replies {
		if err := t.collect(child, item.ID, followUps); err != nil {
			return err
		}
	}
	if item.RepliesHasMore != nil && *item.RepliesHasMore {
		*followUps = append(*followUps, item.ID)
	}
	return nil
}

func (f *Features) validCommentItem(item comment, prefix, parent string) bool {
	return item.Platform == f.network &&
		strings.HasPrefix(item.ID, prefix) &&
		len(item.ID) > len(prefix) &&
		f.commentID(item.ID) &&
		item.ID != parent
}

func validCommentParentID(prefix, commentID, parentID string) bool {
	return strings.HasPrefix(parentID, prefix) &&
		len(parentID) > len(prefix) &&
		compositeID.MatchString(parentID) &&
		parentID != commentID
}

func (f *Features) ReplyToComment(ctx context.Context, _ string, account, id, message string) (string, error) {
	if account != f.user || !f.EngagementSupport().CanReply || !f.commentID(id) {
		return "", ErrForbidden
	}
	var reply struct {
		ID, Platform string
		IsReply      bool
	}
	err := f.call(ctx, http.MethodPost, "/comments/"+url.PathEscape(id)+"/replies", map[string]string{"text": message}, &reply)
	if err != nil {
		return "", err
	}
	if !reply.IsReply || reply.Platform != f.network || !f.commentID(reply.ID) {
		return "", errResponse
	}
	return reply.ID, nil
}

func (f *Features) changeComment(ctx context.Context, account, id, field string, value, allowed bool) error {
	if !allowed || account != f.user || !f.commentID(id) {
		return ErrForbidden
	}
	method := http.MethodPatch
	var payload any
	if field == "" {
		method = http.MethodDelete
	} else {
		payload = map[string]bool{field: value}
	}
	var out struct {
		ID, Platform  string
		Hidden, Liked *bool
	}
	if err := f.call(ctx, method, "/comments/"+url.PathEscape(id), payload, &out); err != nil {
		return err
	}
	if out.ID != id || out.Platform != f.network {
		return errResponse
	}
	if field == "hidden" && (out.Hidden == nil || *out.Hidden != value) {
		return errResponse
	}
	if field == "liked" && (out.Liked == nil || *out.Liked != value) {
		return errResponse
	}
	return nil
}
func (f *Features) HideComment(ctx context.Context, _ string, account, id string) error {
	return f.changeComment(ctx, account, id, "hidden", true, f.EngagementSupport().CanHide)
}
func (f *Features) DeleteComment(ctx context.Context, _ string, account, id string) error {
	return f.changeComment(ctx, account, id, "", false, f.EngagementSupport().CanDelete)
}
func (f *Features) LikeComment(ctx context.Context, _ string, account, id string) error {
	return f.changeComment(ctx, account, id, "liked", true, f.EngagementSupport().CanLike)
}
func (f *Features) UnlikeComment(ctx context.Context, _ string, account, id string) error {
	return f.changeComment(ctx, account, id, "liked", false, f.EngagementSupport().CanLike)
}

func (item comment) project(sup platform.EngagementSupport, post, parent string) platform.Comment {
	return platform.Comment{
		ID: item.ID, ParentID: parent, ConversationID: post, Text: item.Message, CreatedAt: item.CreatedTime,
		AuthorID: item.From.ID, AuthorName: item.From.Name, AuthorHandle: item.From.Username, IsOurs: item.From.IsOwner,
		Hidden: item.IsHidden, CanReply: sup.CanReply && item.CanReply, CanDelete: sup.CanDelete && item.CanDelete,
		CanHide: sup.CanHide && item.CanHide, CanLike: sup.CanLike && item.CanLike, CanUnlike: sup.CanLike && item.CanLike,
		Liked: item.IsLiked, LikeStateKnown: true,
	}
}
