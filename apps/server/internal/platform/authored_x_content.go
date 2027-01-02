package platform

import (
	"html"
	"net/url"
	"strings"
	"time"

	"github.com/openpost/backend/internal/weblink"
)

type xAuthoredEntities struct {
	URLs []struct {
		Start, End int
		URL        string
		Expanded   string `json:"expanded_url"`
		MediaKey   string `json:"media_key"`
	}
	Mentions []struct {
		Start, End   int
		ID, Username string
	}
}

func (post xAuthoredPost) fullText(p *AuthoredPost, quote string) {
	p.Text = post.Text
	entities := post.Entities
	if post.Note != nil {
		p.Text, entities = post.Note.Text, post.Note.Entities
	}
	// X indexes Unicode code points in the unexpanded text.
	offsets := make([]int, 0, len(p.Text)+1)
	for start := range p.Text {
		offsets = append(offsets, start)
	}
	offsets = append(offsets, len(p.Text))
	span := func(start, end int, written string) authoredSpan {
		if start >= 0 && start < end && end < len(offsets) && strings.EqualFold(p.Text[offsets[start]:offsets[end]], written) {
			return authoredSpan{start: offsets[start], end: offsets[end]}
		}
		// The count and the text disagree. Only one place is no guess.
		if at := strings.Index(p.Text, written); at >= 0 && strings.Count(p.Text, written) == 1 {
			return authoredSpan{start: at, end: at + len(written)}
		}
		return authoredSpan{start: -1}
	}
	spans := make([]authoredSpan, 0, len(entities.URLs)+len(entities.Mentions))
	for _, link := range entities.URLs {
		s := span(link.Start, link.End, link.URL)
		s.replacement = link.Expanded
		if s.replacement == "" {
			s.replacement = link.URL
		}
		if link.MediaKey != "" || xAttachedURL(link.Expanded, post.ID, quote) {
			s.replacement = ""
		}
		spans = append(spans, s)
	}
	for _, m := range entities.Mentions {
		s := span(m.Start, m.End, "@"+m.Username)
		s.mention = &AuthoredMention{ProviderID: m.ID, ProfileURL: weblink.Clean("https://x.com/" + m.Username)}
		spans = append(spans, s)
	}
	p.rewrite(spans, html.UnescapeString)
	p.Text = strings.TrimRight(p.Text, " ")
}

func xAttachedURL(address, id, quote string) bool {
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	switch strings.ToLower(u.Hostname()) {
	case "twitter.com", "www.twitter.com", "x.com", "www.x.com", "mobile.twitter.com":
	default:
		return false
	}
	_, path, ok := strings.Cut(u.Path, "/status/")
	if !ok {
		return false
	}
	post, suffix, _ := strings.Cut(path, "/")
	return (quote != "" && post == quote) || (post == id && (strings.HasPrefix(suffix, "photo/") || strings.HasPrefix(suffix, "video/")))
}

type xAuthoredMedia struct {
	Key           string `json:"media_key"`
	Type, URL     string
	Alt           string `json:"alt_text"`
	Width, Height int
	Duration      int `json:"duration_ms"`
	Variants      []struct {
		URL     string
		Type    string `json:"content_type"`
		BitRate int    `json:"bit_rate"`
	}
}

func xMediaByKey(media []xAuthoredMedia, key string) AuthoredMedia {
	for _, file := range media {
		if file.Key != key {
			continue
		}
		m := AuthoredMedia{ID: file.Key, Width: file.Width, Height: file.Height, AltText: file.Alt, Duration: time.Duration(file.Duration) * time.Millisecond}
		switch file.Type {
		case "photo":
			m.Kind, m.URL = AuthoredImage, file.URL
		case "video", "animated_gif":
			m.Kind = AuthoredVideo
			if file.Type == "animated_gif" {
				m.Kind = AuthoredGIF
			}
			best := -1
			for _, v := range file.Variants {
				if v.Type == "video/mp4" && v.URL != "" && v.BitRate > best {
					best, m.URL = v.BitRate, v.URL
				}
			}
		}
		return m
	}
	return AuthoredMedia{}
}
