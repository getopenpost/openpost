package platform

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

func (b *BlueskyAdapter) AuthoredPostSupport() AuthoredPostSupport {
	return AuthoredPostSupport{Supported: true, MinInterval: time.Minute, ThreadQuiet: 90 * time.Second}
}

type authoredRecord struct {
	URI   string
	Value struct {
		Text      *string
		CreatedAt string
		Langs     []string
		Labels    struct{ Values []struct{ Val string } }
		Reply     *struct{ Root, Parent blueskyRecordRef }
		Facets    []struct {
			Index    struct{ ByteStart, ByteEnd int }
			Features []struct {
				Type     string `json:"$type"`
				URI, DID string
			}
		}
		Embed *recordEmbed
	}
}

type recordImage struct {
	Image       blueskyBlob
	Alt         string
	AspectRatio struct{ Width, Height int }
}

type recordEmbed struct {
	Type          string `json:"$type"`
	Images, Items []recordImage
	Video         blueskyBlob
	Alt           string
	AspectRatio   struct{ Width, Height int }
	External      struct{ URI string }
	Media         *recordEmbed
}

func (b *BlueskyAdapter) ListAuthoredPosts(ctx context.Context, token string, input AuthoredPostRequest) (AuthoredPostPage, error) {
	return b.authoredRecords(ctx, token, input, "")
}

func (b *BlueskyAdapter) ReadAuthoredThread(ctx context.Context, token string, input AuthoredPostRequest, id string) (AuthoredPostPage, error) {
	did, _, ok := extractBlueskyATURI(id)
	if !ok || did != input.AccountID {
		return AuthoredPostPage{}, authoredFailure("invalid_post")
	}
	return b.authoredRecords(ctx, token, input, id)
}

// Posts use time-sortable record keys. Read the current records, including
// replies, from the author's repository rather than waiting for indexing.
func (b *BlueskyAdapter) authoredRecords(ctx context.Context, token string, input AuthoredPostRequest, root string) (AuthoredPostPage, error) {
	if !strings.HasPrefix(input.AccountID, "did:") {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	limit := 20
	if root != "" {
		limit = 100
	}
	q := url.Values{"collection": {blueskyPostCollection}, "repo": {input.AccountID}, "limit": {strconv.Itoa(limit)}}
	var records authoredRecordWindow
	for range authoredPageLimit {
		endpoint := nativePostEndpoint(b.PDSURL(), "/xrpc/com.atproto.repo.listRecords", q)
		data, err := blueskyDoBearerJSON[struct {
			Records []authoredRecord
			Cursor  string
		}](ctx, b, http.MethodGet, endpoint, token, nil, "post records")
		if err != nil {
			return AuthoredPostPage{}, authoredReadError(err)
		}
		if data == nil || data.Records == nil {
			return AuthoredPostPage{}, authoredFailure("missing_records")
		}
		done, readErr := records.collect(data.Records, b.PDSURL(), input, root)
		if readErr != nil {
			return AuthoredPostPage{}, readErr
		}
		if done || data.Cursor == "" || len(data.Records) == 0 {
			if root == "" {
				return blueskyAuthoredList(input, records.posts), nil
			}
			if records.root == nil {
				return AuthoredPostPage{}, ErrAuthoredPostGone
			}
			return AuthoredPostPage{Posts: authoredThread(*records.root, records.posts, input)}, nil
		}
		if _, err := nativePostContinuation(data.Cursor, q.Get("cursor")); err != nil {
			return AuthoredPostPage{}, err
		}
		q.Set("cursor", data.Cursor)
	}
	return AuthoredPostPage{}, authoredFailure("record_page_limit")
}

type authoredRecordWindow struct {
	root  *AuthoredPost
	posts []AuthoredPost
}

func (record authoredRecord) ownedKey(account string) string {
	did, key, ok := extractBlueskyATURI(record.URI)
	if !ok || did != account || !strings.HasPrefix(record.URI, "at://"+did+"/") {
		return ""
	}
	return key
}

func (w *authoredRecordWindow) collect(records []authoredRecord, server string, input AuthoredPostRequest, root string) (bool, error) {
	for _, record := range records {
		key := record.ownedKey(input.AccountID)
		if key == "" {
			continue
		}
		if root == "" && key <= input.Position {
			return true, nil
		}
		if root != "" && record.URI < root {
			return true, nil
		}
		p := record.post(server, input.AccountID)
		if p.CreatedAt.IsZero() || record.Value.Text == nil {
			return false, authoredFailure("invalid_record")
		}
		switch {
		case root == "":
			if !p.CreatedAt.After(input.Since) {
				return true, nil
			}
			w.posts = append(w.posts, p)
		case p.ID == root:
			w.root = &p
			return true, nil
		case p.RootID == root:
			w.posts = append(w.posts, p)
		}
	}
	return false, nil
}

func blueskyAuthoredList(input AuthoredPostRequest, posts []AuthoredPost) AuthoredPostPage {
	return authoredList(input, posts, func(p AuthoredPost) string { _, key, _ := extractBlueskyATURI(p.ID); return key })
}

func (record authoredRecord) post(server, did string) AuthoredPost {
	v := record.Value
	p := AuthoredPost{
		ID: record.URI, RootID: record.URI, Kind: AuthoredOriginal, Audience: AuthoredPublic,
		CreatedAt: ProviderTime(v.CreatedAt), URL: weblink.Clean(blueskyNativePostURL(did, record.URI)),
	}
	if v.Text != nil {
		p.Text = *v.Text
	}
	if len(v.Langs) > 0 {
		p.Language = v.Langs[0]
	}
	if v.Reply != nil {
		p.RootID, p.ParentID, p.Kind = v.Reply.Root.URI, v.Reply.Parent.URI, AuthoredReply
		author, _, ok := extractBlueskyATURI(p.ParentID)
		if ok && author == did {
			p.Kind = AuthoredSelfReply
		}
	}
	for _, label := range v.Labels.Values {
		if label.Val != "" && label.Val != "!no-unauthenticated" {
			p.Sensitive = true
		}
		if label.Val == "!no-unauthenticated" {
			p.Audience = AuthoredLimited
		}
	}
	record.expandFacets(&p)
	if v.Embed != nil {
		v.Embed.apply(&p, server, did)
	}
	return p
}

func (record authoredRecord) expandFacets(p *AuthoredPost) {
	var spans []authoredSpan
	for _, facet := range record.Value.Facets {
		for _, f := range facet.Features {
			s := authoredSpan{start: facet.Index.ByteStart, end: facet.Index.ByteEnd}
			switch f.Type {
			case "app.bsky.richtext.facet#link":
				if f.URI == "" {
					continue
				}
				s.replacement = f.URI
			case "app.bsky.richtext.facet#mention":
				s.mention = &AuthoredMention{ProviderID: f.DID, ProfileURL: weblink.Clean("https://bsky.app/profile/" + f.DID)}
			default:
				continue
			}
			spans = append(spans, s)
		}
	}
	p.rewrite(spans, func(s string) string { return s })
}

func (e *recordEmbed) apply(p *AuthoredPost, server, did string) {
	blobURL := func(blob blueskyBlob) string {
		if blob.Ref.Link == "" {
			return ""
		}
		return nativePostEndpoint(server, "/xrpc/com.atproto.sync.getBlob", url.Values{"cid": {blob.Ref.Link}, "did": {did}})
	}
	switch e.Type {
	case "app.bsky.embed.record", "app.bsky.embed.recordWithMedia":
		p.Kind = AuthoredQuote
		if e.Media != nil {
			e.Media.apply(p, server, did)
		}
	case "app.bsky.embed.external":
		p.card(e.External.URI)
	case "app.bsky.embed.images", "app.bsky.embed.gallery":
		for _, img := range append(e.Images, e.Items...) {
			p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredImage, URL: blobURL(img.Image), AltText: img.Alt, Width: img.AspectRatio.Width, Height: img.AspectRatio.Height})
		}
	case "app.bsky.embed.video":
		p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredVideo, URL: blobURL(e.Video), AltText: e.Alt, Width: e.AspectRatio.Width, Height: e.AspectRatio.Height})
	default:
		p.OtherParts = append(p.OtherParts, "an attachment")
	}
}
