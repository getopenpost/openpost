package api

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

// Page includes only continuation values the caller can use. An offset on a
// cursor response would count from the cursor, not the beginning of the list.
type Page[T any] struct {
	Items      []T    `json:"items"`
	Total      *int   `json:"total,omitempty"`
	Limit      int    `json:"limit"`
	Offset     *int   `json:"offset,omitempty"`
	HasMore    bool   `json:"has_more"`
	NextOffset int    `json:"next_offset,omitempty"`
	NextCursor string `json:"next_cursor,omitempty"`
}

func getPage[T any](ctx context.Context, c *Client, path string, query url.Values) (*Page[T], error) {
	page := &Page[T]{}
	meta, err := c.send(ctx, http.MethodGet, path+"?"+query.Encode(), nil, &page.Items)
	if err != nil {
		return nil, err
	}
	h := meta.Header
	page.Limit, _ = strconv.Atoi(h.Get("X-Limit"))
	page.NextCursor = h.Get("X-Next-Cursor")
	page.HasMore = page.NextCursor != "" || h.Get("X-Has-More") == "true"
	if query.Get("cursor") == "" {
		offset, _ := strconv.Atoi(h.Get("X-Offset"))
		page.Offset = &offset
		if page.HasMore {
			page.NextOffset, _ = strconv.Atoi(h.Get("X-Next-Offset"))
		}
	}
	if total, err := strconv.Atoi(h.Get("X-Total-Count")); err == nil {
		page.Total = &total
	}
	return page, nil
}
