package platform

import (
	"context"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

// "owner" is answered only for media the account created itself, so it also
// tells a collaboration that somebody else started.
const instagramAuthoredFields = "id,owner,username,caption,timestamp,permalink,media_product_type,media_type,media_url,alt_text,children{id,media_type,media_url,alt_text}"

func (i *InstagramAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{
		Supported: true, RequiredScopes: []string{i.instagramScope("instagram_basic")},
		MinInterval: 3 * time.Minute, ThreadQuiet: 3 * time.Minute,
		// Only professional accounts connect, and those are always public.
		AudienceUnknown: true,
		Note:            InstagramAudienceNote,
	}
}

// InstagramAudienceNote holds for every connection to Instagram.
const InstagramAudienceNote = "Instagram doesn't say when a post is for close friends only. Choose Ask me first if you share such posts."

type authoredInstagramPost struct {
	authoredGraphPost
	Product string `json:"media_product_type"`
}

func (i *InstagramAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	if !instagramLoginUserID.MatchString(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	return listMetaAuthoredPosts(ctx, i.graphURL(input.AccountID+"/media"), instagramAuthoredFields, token, input, func(item authoredInstagramPost) (AuthoredPost, bool) {
		return i.authoredPost(item, input), item.Product != "STORY" && item.Product != "AD"
	})
}

func (i *InstagramAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	if !instagramLoginUserID.MatchString(id) {
		return AuthoredPostPage{}, authoredFailure("invalid_post")
	}
	item, err := readMetaAuthoredPost[authoredInstagramPost](ctx, i.graphURL(id), instagramAuthoredFields, token)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	p := i.authoredPost(item, input)
	if p.ID != id || p.CreatedAt.IsZero() {
		return AuthoredPostPage{}, authoredFailure("post_mismatch")
	}
	return AuthoredPostPage{Posts: []AuthoredPost{p}}, nil
}

func (i *InstagramAdapter) authoredPost(item authoredInstagramPost, input AuthoredPostRequest) AuthoredPost {
	p := AuthoredPost{
		ID: item.ID, RootID: item.ID, Kind: AuthoredOriginal, CreatedAt: ProviderTime(item.Timestamp),
		Text: item.Caption, Mentions: MetaMentions(item.Caption), URL: weblink.Clean(item.Permalink),
	}
	if !i.createdBy(item, input) {
		p.Kind = AuthoredRepost
	}
	item.addFiles(&p)
	return p
}

func (i *InstagramAdapter) createdBy(item authoredInstagramPost, input AuthoredPostRequest) bool {
	if item.Owner.ID == "" {
		return item.Username != "" && strings.EqualFold(item.Username, strings.TrimPrefix(input.AccountHandle, "@"))
	}
	// Instagram Login stores its own user_id, which need not be the owner's ID.
	return i.instagramLogin || item.Owner.ID == input.AccountID
}
