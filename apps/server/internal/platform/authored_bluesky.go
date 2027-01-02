package platform

import (
	"cmp"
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

// Record keys hold the time a client made them, so they sort. Read the current
// records, including replies, from the author's repository rather than waiting
// for indexing.
func (b *BlueskyAdapter) authoredRecords(ctx context.Context, token string, input AuthoredPostRequest, root string) (AuthoredPostPage, error) {
	if !strings.HasPrefix(input.AccountID, "did:") {
		return AuthoredPostPage{}, authoredFailure("invalid_account")
	}
	limit := 20
	if root != "" {
		limit = 100
	}
	q := url.Values{"collection": {blueskyPostCollection}, "repo": {input.AccountID}, "limit": {strconv.Itoa(limit)}}
	records := authoredRecordWindow{after: cmp.Or(input.Position, blueskyRecordKey(input.Since, 0)), until: blueskyRecordKey(time.Now(), 0)}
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
		if records.collect(data.Records, b.PDSURL(), input, root) || data.Cursor == "" || len(data.Records) == 0 {
			if root == "" {
				return records.page(input), nil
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
	// after and until bound the record keys a list reads, newest is the last
	// one it saw.
	after, until, newest string
	root                 *AuthoredPost
	posts                []AuthoredPost
}

func (record authoredRecord) ownedKey(account string) string {
	did, key, ok := extractBlueskyATURI(record.URI)
	if !ok || did != account || !strings.HasPrefix(record.URI, "at://"+did+"/") {
		return ""
	}
	return key
}

// collect reports whether the walk reached its end.
func (w *authoredRecordWindow) collect(records []authoredRecord, server string, input AuthoredPostRequest, root string) bool {
	for _, record := range records {
		key := record.ownedKey(input.AccountID)
		if key == "" {
			continue
		}
		if root != "" {
			if w.part(record, server, input, root) {
				return true
			}
			continue
		}
		// A key without a time, or from a clock that runs ahead, would hide
		// every later post once the next read continues after it.
		if !blueskyRecordKeyPattern.MatchString(key) || key > w.until {
			continue
		}
		if key <= w.after {
			return true
		}
		w.newest = max(w.newest, key)
		// An imported post is a new record with its old date.
		if p := record.post(server, input.AccountID); p.CreatedAt.After(input.Since) {
			w.posts = append(w.posts, p)
		}
	}
	return false
}

func (w *authoredRecordWindow) part(record authoredRecord, server string, input AuthoredPostRequest, root string) bool {
	if record.URI < root {
		return true
	}
	p := record.post(server, input.AccountID)
	if p.ID == root {
		w.root = &p
		return true
	}
	if p.RootID == root {
		w.posts = append(w.posts, p)
	}
	return false
}

func (w *authoredRecordWindow) page(input AuthoredPostRequest) AuthoredPostPage {
	page := authoredList(input, w.posts, func(p AuthoredPost) string { _, key, _ := extractBlueskyATURI(p.ID); return key })
	page.seen(w.newest)
	return page
}

func (record authoredRecord) post(server, did string) AuthoredPost {
	v := record.Value
	p := AuthoredPost{
		ID: record.URI, RootID: record.URI, Kind: AuthoredOriginal, Audience: AuthoredPublic,
		CreatedAt: ProviderTime(v.CreatedAt), URL: weblink.Clean(blueskyNativePostURL(did, record.URI)),
	}
	if p.CreatedAt.IsZero() {
		p.CreatedAt = blueskyRecordTime(record.ownedKey(did))
	}
	if v.Text != nil {
		p.Text = *v.Text
	} else {
		p.OtherParts = append(p.OtherParts, unreadableText)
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
			p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredImage, ID: img.Image.Ref.Link, URL: blobURL(img.Image), AltText: img.Alt, Width: img.AspectRatio.Width, Height: img.AspectRatio.Height})
		}
	case "app.bsky.embed.video":
		p.Media = append(p.Media, AuthoredMedia{Kind: AuthoredVideo, ID: e.Video.Ref.Link, URL: blobURL(e.Video), AltText: e.Alt, Width: e.AspectRatio.Width, Height: e.AspectRatio.Height})
	default:
		p.OtherParts = append(p.OtherParts, "an attachment")
	}
}
