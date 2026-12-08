package api

import (
	"context"
	"net/http"
	"net/url"
)

type Comment struct {
	ID                string `json:"id"`
	RenditionID       string `json:"rendition_id"`
	ProviderCommentID string `json:"provider_comment_id"`
	AuthorID          string `json:"author_id,omitempty"`
	AuthorName        string `json:"author_name,omitempty"`
	AuthorAvatarURL   string `json:"author_avatar_url,omitempty"`
	Text              string `json:"text"`
	CreatedAt         string `json:"created_at,omitempty"`
	Hidden            bool   `json:"hidden"`
	CanReply          bool   `json:"can_reply"`
	CanHide           bool   `json:"can_hide"`
	CanDelete         bool   `json:"can_delete"`
}

type CommentActionOutput struct {
	Message string `json:"message"`
	ID      string `json:"id,omitempty"`
}

func (c *Client) ListRenditionComments(ctx context.Context, renditionID string) ([]Comment, error) {
	var out struct {
		Comments []Comment `json:"comments"`
	}
	if err := c.GetJSON(ctx, "/api/v1/renditions/"+url.PathEscape(renditionID)+"/comments", &out); err != nil {
		return nil, err
	}
	return out.Comments, nil
}

func (c *Client) ReplyToComment(ctx context.Context, commentID, body string) (*CommentActionOutput, error) {
	return doJSON[CommentActionOutput](ctx, c, http.MethodPost, "/api/v1/comments/"+url.PathEscape(commentID)+"/reply", map[string]string{"body": body})
}

func (c *Client) HideComment(ctx context.Context, commentID string) (*CommentActionOutput, error) {
	return doJSON[CommentActionOutput](ctx, c, http.MethodPost, "/api/v1/comments/"+url.PathEscape(commentID)+"/hide", map[string]any{})
}

func (c *Client) DeleteComment(ctx context.Context, commentID string) (*CommentActionOutput, error) {
	return doJSON[CommentActionOutput](ctx, c, http.MethodDelete, "/api/v1/comments/"+url.PathEscape(commentID), nil)
}
