package platform

import (
	"context"
	"encoding/json"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

const (
	threadsReadBase     = "https://graph.threads.net/v1.0/"
	threadsListFields   = "id,text,owner,timestamp,username,permalink,is_reply,is_quote_post,reposted_post,ghost_post_status,ghost_post_expiration_timestamp"
	threadsDetailFields = threadsListFields + ",media_type,media_url,alt_text,gif_url,link_attachment_url,poll_attachment,text_entities,text_attachment,is_spoiler_media,children{id,media_type,media_url,alt_text,is_spoiler_media}"
)

func (t *ThreadsAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{
		Supported: true, RequiredScopes: []string{"threads_basic", threadsReadRepliesScope},
		MinInterval: 3 * time.Minute, ThreadQuiet: 3 * time.Minute,
		// A profile can be private, and the API never says so.
		AudienceUnknown: true,
		Note:            "Threads doesn't say whether your profile is public. Choose Ask me first if it's private.",
	}
}

type authoredThreadsPost struct {
	authoredGraphPost
	Quote        bool            `json:"is_quote_post"`
	Ghost        string          `json:"ghost_post_status"`
	Expiration   string          `json:"ghost_post_expiration_timestamp"`
	Link         string          `json:"link_attachment_url"`
	GIF          string          `json:"gif_url"`
	Poll         json.RawMessage `json:"poll_attachment"`
	TextEntities json.RawMessage `json:"text_entities"`
	Attachment   *struct {
		Plaintext *string
		Link      string `json:"link_attachment_url"`
	} `json:"text_attachment"`
}

func (t *ThreadsAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	if !validThreadsID(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	return listMetaAuthoredPosts(ctx, threadsReadBase+input.AccountID+"/threads", threadsListFields, token, input, func(item authoredThreadsPost) (AuthoredPost, bool) {
		return item.post(), item.Owner.ID == input.AccountID && !item.IsReply
	})
}

func readThreadsPart(ctx context.Context, token, id string) (authoredThreadsPost, error) {
	if !validThreadsID(id) {
		return authoredThreadsPost{}, authoredFailure("invalid_post")
	}
	item, err := readMetaAuthoredPost[authoredThreadsPost](ctx, threadsReadBase+id, threadsDetailFields, token)
	if err == nil && (item.ID != id || ProviderTime(item.Timestamp).IsZero()) {
		err = authoredFailure("invalid_thread")
	}
	return item, err
}

func (t *ThreadsAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	item, err := readThreadsPart(ctx, token, id)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	if input.AccountID == "" || item.Owner.ID != input.AccountID || item.IsReply {
		return AuthoredPostPage{}, authoredFailure("post_mismatch")
	}
	root := item.post()
	replies, err := threadsReplyEdges(ctx, token, id)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	input.MaxPosts = authoredLimit(input, 50)
	return hydrateThreadsReplies(ctx, token, authoredThread(root, replies, input))
}

func hydrateThreadsReplies(ctx context.Context, token string, parts []AuthoredPost) (AuthoredPostPage, error) {
	// The conversation omits text attachments, alt text and spoiler flags.
	// Hydrate only replies connected by an unbroken chain of owned parents.
	for i, edge := range parts[1:] {
		detail, readErr := readThreadsPart(ctx, token, edge.ID)
		if readErr != nil {
			return AuthoredPostPage{}, readErr
		}
		p := detail.post()
		p.RootID, p.ParentID = edge.RootID, edge.ParentID
		if p.Kind == AuthoredOriginal || p.Kind == AuthoredReply {
			p.Kind = AuthoredSelfReply
		}
		if p.Audience != AuthoredLimited {
			p.Audience = edge.Audience
		}
		parts[i+1] = p
	}
	return AuthoredPostPage{Posts: parts}, nil
}

func (item authoredThreadsPost) post() AuthoredPost {
	p := AuthoredPost{
		ID: item.ID, RootID: item.ID, Kind: AuthoredOriginal, CreatedAt: ProviderTime(item.Timestamp),
		Text: item.Text, URL: weblink.Clean(item.Permalink), HasPoll: hasJSONValue(item.Poll),
	}
	switch {
	case item.RepostedPost != nil || item.MediaType == "REPOST_FACADE":
		p.Kind = AuthoredRepost
	case item.Quote:
		p.Kind = AuthoredQuote
	case item.IsReply:
		p.Kind = AuthoredReply
	}
	if item.Ghost != "" || item.Expiration != "" {
		p.Audience = AuthoredLimited
	}
	item.addText(&p)
	p.Sensitive = item.Spoiler || strings.Contains(strings.ToLower(string(item.TextEntities)), "spoiler")
	if item.GIF != "" {
		p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredGIF, ID: item.ID + " gif", URL: item.GIF})
	}
	item.addFiles(&p)
	return p
}

func threadsReplyEdges(ctx context.Context, token, id string) ([]AuthoredPost, error) {
	q := url.Values{"fields": {"id,timestamp,is_reply_owned_by_me,root_post,replied_to,hide_status"}, oauthParamAccessToken: {token}}
	type reply struct {
		threadsGraphComment
		Root struct{ ID string } `json:"root_post"`
	}
	conversation, err := fetchMetaGraphEdge[reply](ctx, threadsReadBase+id+"/conversation?"+q.Encode(), "threads replies", &metaGraphBudget{})
	if err != nil {
		return nil, authoredReadError(metaCommentReadError(err))
	}
	var replies []AuthoredPost
	for _, r := range conversation {
		if !r.IsReplyOwnedByMe || r.Root.ID != id || r.RepliedTo.ID == "" {
			continue
		}
		p := AuthoredPost{ID: r.ID, RootID: id, ParentID: r.RepliedTo.ID, Kind: AuthoredSelfReply, CreatedAt: ProviderTime(r.Timestamp)}
		switch r.HideStatus {
		case "", "NOT_HUSHED", "UNHUSHED":
		default:
			p.Audience = AuthoredLimited
		}
		replies = append(replies, p)
	}
	return replies, nil
}

func (item authoredThreadsPost) addText(p *AuthoredPost) {
	if a := item.Attachment; a != nil {
		if a.Plaintext == nil {
			p.OtherParts = append(p.OtherParts, "a text attachment")
		} else {
			if p.Text != "" {
				p.Text += "\n\n"
			}
			p.Text += *a.Plaintext
		}
		p.card(a.Link)
	}
	p.card(item.Link)
	p.Mentions = MetaMentions(p.Text)
}
