package zernio

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/openpost/backend/internal/platform"
)

type comment struct {
	ID, Platform, ParentID, Message, CreatedTime string
	From                                         struct {
		ID, Name, Username string
		IsOwner            bool
	}
	CanReply, CanDelete, CanHide, CanLike, IsHidden, IsLiked, RepliesHasMore bool
	Replies                                                                  []comment
}

var compositeID = regexp.MustCompile(`^[a-zA-Z0-9_:./@+=~(),%-]{1,1000}$`)

func (f *Features) commentID(id string) bool {
	rest, ok := strings.CutPrefix(id, f.account+":")
	post, reply, split := strings.Cut(rest, ":")
	return ok && split && post != "" && reply != "" && compositeID.MatchString(id)
}

func (f *Features) ListComments(ctx context.Context, _ string, account, post string) ([]platform.Comment, error) {
	if account != f.user || !f.EngagementSupport().Enabled || !socialIdentifier.MatchString(post) {
		return nil, ErrForbidden
	}
	thread := commentThread{features: f, post: post, seen: make(map[string]bool), budget: 32}
	if err := thread.list(ctx, ""); err != nil {
		return nil, err
	}
	return thread.items, nil
}

type commentThread struct {
	features *Features
	post     string
	seen     map[string]bool
	items    []platform.Comment
	budget   int
}

func (t *commentThread) list(ctx context.Context, parent string) error {
	q := url.Values{"accountId": {t.features.account}, "postId": {t.post}, "limit": {"100"}}
	if parent != "" {
		q.Set("parentCommentId", parent)
	}
	for t.budget > 0 {
		t.budget--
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
		for _, item := range page.Data {
			if err := t.collect(ctx, item, parent); err != nil {
				return err
			}
		}
		if !page.Pagination.HasMore {
			return nil
		}
		q.Set("cursor", page.Pagination.NextCursor)
	}
	return errResponse
}

func (t *commentThread) collect(ctx context.Context, item comment, parent string) error {
	f := t.features
	prefix := f.account + ":" + t.post + ":"
	if item.Platform != f.network || !strings.HasPrefix(item.ID, prefix) || !f.commentID(item.ID) || item.ID == parent {
		return errResponse
	}
	if t.seen[item.ID] {
		return nil
	}
	t.seen[item.ID] = true
	if item.ParentID != "" {
		if !strings.HasPrefix(item.ParentID, prefix) {
			return errResponse
		}
		parent = item.ParentID
	}
	t.items = append(t.items, item.project(f.EngagementSupport(), t.post, parent))
	for _, child := range item.Replies {
		if err := t.collect(ctx, child, item.ID); err != nil {
			return err
		}
	}
	if item.RepliesHasMore {
		return t.list(ctx, item.ID)
	}
	return nil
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
