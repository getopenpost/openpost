package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

const (
	facebookAttachmentFields = "type,media_type,target{id},unshimmed_url,media"
	facebookAuthoredFields   = "id,message,created_time,permalink_url,from,parent_id,is_published,status_type,privacy,targeting," +
		"attachments{" + facebookAttachmentFields + ",subattachments.limit(100){" + facebookAttachmentFields + "}}"
	// Graph looks up at most this many IDs in one request.
	facebookLookupIDs = 50
)

func (f *FacebookAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{
		Supported: true, RequiredScopes: []string{"pages_read_engagement"},
		MinInterval: 3 * time.Minute, ThreadQuiet: 3 * time.Minute,
	}
}

type authoredFacebookPost struct {
	nativeGraphPost
	StatusType string `json:"status_type"`
	Privacy    struct {
		Value string `json:"value"`
	} `json:"privacy"`
	Targeting   json.RawMessage                         `json:"targeting"`
	Attachments metaGraphCollection[facebookAttachment] `json:"attachments"`
}

type facebookAttachment struct {
	Type      string `json:"type"`
	MediaType string `json:"media_type"`
	Link      string `json:"unshimmed_url"`
	Target    struct {
		ID string `json:"id"`
	} `json:"target"`
	Media struct {
		Image  facebookImage `json:"image"`
		Source string        `json:"source"`
	} `json:"media"`
	Subattachments metaGraphCollection[facebookAttachment] `json:"subattachments"`
}

type facebookImage struct {
	Src    string `json:"src"`
	Source string `json:"source"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

func (f *FacebookAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	if !numericContent.MatchString(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	return listMetaAuthoredPosts(ctx, f.graphURL(input.AccountID+"/posts"), facebookAuthoredFields, token, input, func(item authoredFacebookPost) (AuthoredPost, bool) {
		return item.post(), item.publishedBy(input.AccountID)
	})
}

func (f *FacebookAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	if !safeContentID.MatchString(id) {
		return AuthoredPostPage{}, authoredFailure("invalid_post")
	}
	item, err := readMetaAuthoredPost[authoredFacebookPost](ctx, f.graphURL(url.PathEscape(id)), facebookAuthoredFields, token)
	if err != nil {
		return AuthoredPostPage{}, err
	}
	p := item.post()
	if p.ID != id || p.CreatedAt.IsZero() || !item.publishedBy(input.AccountID) {
		return AuthoredPostPage{}, authoredFailure("post_mismatch")
	}
	if err := f.addPhotoDetails(ctx, token, &p); err != nil {
		return AuthoredPostPage{}, err
	}
	return AuthoredPostPage{Posts: []AuthoredPost{p}}, nil
}

func (item authoredFacebookPost) post() AuthoredPost {
	p := AuthoredPost{
		ID: item.ID, RootID: item.ID, Kind: AuthoredOriginal, CreatedAt: ProviderTime(item.CreatedTime),
		Text: item.Message, URL: weblink.Clean(item.PermalinkURL),
	}
	switch targeting := strings.TrimSpace(string(item.Targeting)); {
	case item.Privacy.Value == "":
	case item.Privacy.Value == "EVERYONE" && (!hasJSONValue(item.Targeting) || targeting == "{}" || targeting == "[]"):
		p.Audience = AuthoredPublic
	default:
		p.Audience = AuthoredLimited
	}
	for _, attachment := range item.Attachments.Data {
		attachment.addTo(&p)
	}
	switch {
	case slices.ContainsFunc(item.Attachments.Data, facebookAttachment.ownPicture):
		// Facebook announces a new profile or cover picture. Nobody wrote that.
		p.Kind = AuthoredRepost
	case item.ParentID == "" && (item.StatusType != "shared_story" || p.LinkURL != "" || slices.ContainsFunc(item.Attachments.Data, facebookAttachment.leadsOut)):
	case strings.TrimSpace(item.Message) == "":
		p.Kind = AuthoredRepost
	default:
		p.Kind = AuthoredQuote
	}
	return p
}

func (a facebookAttachment) ownPicture() bool {
	return a.Type == "cover_photo" || a.Type == "profile_media"
}

// leadsOut tells the preview of a page elsewhere from something on Facebook
// that was shared. Both make the post a "shared_story".
func (a facebookAttachment) leadsOut() bool {
	if a.Type != "share" && a.MediaType != "link" {
		return false
	}
	link, err := url.Parse(a.Link)
	if err != nil || link.Hostname() == "" {
		return false
	}
	host := strings.ToLower(link.Hostname())
	return !slices.ContainsFunc([]string{"facebook.com", "fb.com", "fb.me", "fb.watch"}, func(own string) bool {
		return host == own || strings.HasSuffix(host, "."+own)
	})
}

func (a facebookAttachment) addTo(p *AuthoredPost) {
	if len(a.Subattachments.Data) > 0 {
		for _, each := range a.Subattachments.Data {
			each.addTo(p)
		}
		if a.Subattachments.Paging.Next != "" {
			p.OtherParts = append(p.OtherParts, "more pictures or videos")
		}
		return
	}
	if a.Target.ID != "" {
		// A post of one photo or video is also known by the ID of its file.
		p.Aliases = append(p.Aliases, a.Target.ID)
	}
	media := AuthoredMedia{ID: a.Target.ID}
	switch {
	case a.MediaType == "photo" || a.Type == "photo":
		media.Kind, media.URL = AuthoredImage, a.Media.Image.Src
		media.Width, media.Height = a.Media.Image.Width, a.Media.Image.Height
		p.Media = append(p.Media, media)
	case a.MediaType == "video" || strings.HasPrefix(a.Type, "video"):
		media.Kind, media.URL = AuthoredVideo, a.Media.Source
		p.Media = append(p.Media, media)
	case a.leadsOut():
		if p.LinkURL != "" && p.LinkURL != a.Link {
			p.OtherParts = append(p.OtherParts, "more than one link")
			return
		}
		// The text often has the same link without its scheme or last slash.
		_, bare, _ := strings.Cut(a.Link, "://")
		if !strings.Contains(p.Text, strings.TrimSuffix(bare, "/")) {
			p.LinkURL = a.Link
		}
	case a.MediaType == "event" || a.Type == "event":
		p.OtherParts = append(p.OtherParts, "an event")
	default:
		p.OtherParts = append(p.OtherParts, "an attachment")
	}
}

// addPhotoDetails replaces the previews a post lists by its full pictures and
// adds the descriptions their author wrote. Without an answer the previews stay.
func (f *FacebookAdapter) addPhotoDetails(ctx context.Context, token string, p *AuthoredPost) error {
	var ids []string
	for _, media := range p.Media {
		if media.Kind == AuthoredImage && numericContent.MatchString(media.ID) {
			ids = append(ids, media.ID)
		}
	}
	for batch := range slices.Chunk(ids, facebookLookupIDs) {
		photos, err := readMetaAuthored[map[string]struct {
			Images  []facebookImage `json:"images"`
			AltText string          `json:"alt_text_custom"`
		}](ctx, f.graphURL(""), token, url.Values{"ids": {strings.Join(batch, ",")}, "fields": {"images,alt_text_custom"}})
		if err != nil {
			var known *NativePostError
			if errors.As(err, &known) && known.Status == NativePostRateLimited {
				return err
			}
			return ctx.Err()
		}
		for i, media := range p.Media {
			photo, found := photos[media.ID]
			if !found || media.Kind != AuthoredImage {
				continue
			}
			p.Media[i].AltText = photo.AltText
			for _, image := range photo.Images {
				if image.Source != "" && image.Width >= p.Media[i].Width {
					p.Media[i].URL, p.Media[i].Width, p.Media[i].Height = image.Source, image.Width, image.Height
				}
			}
		}
	}
	return nil
}
