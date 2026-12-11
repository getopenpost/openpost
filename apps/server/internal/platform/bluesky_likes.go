package platform

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const blueskyLikeCollection = "app.bsky.feed.like"

func (b *BlueskyAdapter) LikeComment(ctx context.Context, token, account, id string) error {
	return b.setReplyLike(ctx, token, account, id, true)
}

func (b *BlueskyAdapter) UnlikeComment(ctx context.Context, token, account, id string) error {
	return b.setReplyLike(ctx, token, account, id, false)
}

func (b *BlueskyAdapter) setReplyLike(ctx context.Context, token, account, id string, liked bool) error {
	var ref struct {
		URI string `json:"uri"`
		CID string `json:"cid"`
	}
	if account == "" || json.Unmarshal([]byte(id), &ref) != nil || ref.CID == "" || !strings.HasPrefix(ref.URI, "at://") || !strings.Contains(ref.URI, "/app.bsky.feed.post/") {
		return errors.New("invalid Bluesky reply reference")
	}
	headers := map[string]string{headerAuthorization: bearerPrefix + token}
	current, err := b.viewerLike(ctx, headers, ref.URI, ref.CID)
	if err != nil {
		return err
	}
	// The like is a separate record in our own repository. Never accept its
	// record key from callers or use the reply's key to remove a reaction.

	if (current != "") == liked {
		return nil
	}
	payload := map[string]any{"repo": account, "collection": blueskyLikeCollection}
	if !liked {
		rkey, err := blueskyLikeKey(account, current)
		if err != nil {
			return err
		}
		payload["rkey"] = rkey
		_, err = b.doJSON(ctx, http.MethodPost, b.pdsURL+"/xrpc/com.atproto.repo.deleteRecord", payload, headers)
		return err
	}
	payload["record"] = map[string]any{bskyRecordTypeField: blueskyLikeCollection, "subject": ref, "createdAt": time.Now().UTC().Format(time.RFC3339Nano)}
	created, err := b.doJSON(ctx, http.MethodPost, b.pdsURL+"/xrpc/com.atproto.repo.createRecord", payload, headers)
	if err != nil {
		return err
	}
	var result struct{ URI string }
	if err = json.Unmarshal(created, &result); err != nil {
		return err
	}
	_, err = blueskyLikeKey(account, result.URI)
	return err
}

func blueskyLikeKey(account, uri string) (string, error) {
	key, ok := strings.CutPrefix(uri, "at://"+account+"/"+blueskyLikeCollection+"/")
	if !ok || key == "" || strings.ContainsAny(key, "/?#") {
		return "", errors.New("invalid Bluesky like record")
	}
	return key, nil
}

func (b *BlueskyAdapter) viewerLike(ctx context.Context, headers map[string]string, uri, cid string) (string, error) {
	data, err := b.doRequest(ctx, http.MethodGet, b.pdsURL+"/xrpc/app.bsky.feed.getPosts?uris="+url.QueryEscape(uri), nil, headers)
	if err != nil {
		return "", err
	}
	var page struct {
		Posts []struct {
			URI, CID string
			Viewer   *struct{ Like string }
		}
	}
	if json.Unmarshal(data, &page) != nil || len(page.Posts) != 1 || page.Posts[0].URI != uri || page.Posts[0].CID != cid || page.Posts[0].Viewer == nil {
		return "", errors.New("could not verify the current Bluesky reply")
	}
	return page.Posts[0].Viewer.Like, nil
}
