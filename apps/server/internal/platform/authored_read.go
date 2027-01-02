package platform

import (
	"cmp"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Bound walks of newest-first feeds. If the checkpoint is still out of
// reach, fail the read instead of silently advancing across a gap.
const authoredPageLimit = 10

const unreadableText = "text that could not be read"

func authoredFailure(code string) error {
	return NewNativePostError(NativePostFailed, code, 0)
}

func authoredReadError(err error) error {
	var httpErr *HTTPError
	if errors.As(err, &httpErr) && (httpErr.StatusCode == http.StatusNotFound || httpErr.StatusCode == http.StatusGone || httpErr.Code == "RecordNotFound") {
		return ErrAuthoredPostGone
	}
	return classifyNativePostError(err)
}

func authoredLimit(input AuthoredPostRequest, limit int) int {
	if input.MaxPosts > 0 {
		return min(limit, input.MaxPosts)
	}
	return limit
}

// Feed walks collect newest first. Resume after the last item actually
// returned, even when a burst spans several provider pages.
func authoredList(input AuthoredPostRequest, posts []AuthoredPost, position func(AuthoredPost) string) AuthoredPostPage {
	slices.Reverse(posts)
	n := authoredLimit(input, len(posts))
	page := AuthoredPostPage{Posts: posts[:n], More: n < len(posts), Next: input.Position}
	if n > 0 {
		page.Next = position(posts[n-1])
	}
	return page
}

// A position in a feed without cursors of its own. Times are compared in whole
// seconds, because some networks give no finer ones, so it also names its post.
func timedPosition(p AuthoredPost) string {
	return strconv.FormatInt(p.CreatedAt.Unix(), 10) + ":" + p.ID
}

// AuthoredSince is the second from which a feed without cursors is read again.
func AuthoredSince(input AuthoredPostRequest) (time.Time, error) {
	since := input.Since.Unix()
	if input.Position != "" {
		stamp, _, _ := strings.Cut(input.Position, ":")
		at, err := strconv.ParseInt(stamp, 10, 64)
		if err != nil {
			return time.Time{}, authoredFailure("invalid_position")
		}
		since = max(since, at)
	}
	return time.Unix(max(since, 0), 0).UTC(), nil
}

// FreshAuthoredPosts cuts a list that comes newest first where an earlier read
// ended. A post without an identity or a time never holds up the others.
func FreshAuthoredPosts(input AuthoredPostRequest, posts []AuthoredPost) []AuthoredPost {
	since, err := AuthoredSince(input)
	if err != nil {
		return nil
	}
	posts = slices.DeleteFunc(slices.Clone(posts), func(p AuthoredPost) bool {
		return !safeContentID.MatchString(p.ID) || p.CreatedAt.IsZero()
	})
	end := slices.IndexFunc(posts, func(p AuthoredPost) bool {
		return p.CreatedAt.Before(since) || timedPosition(p) == input.Position
	})
	if end < 0 {
		return posts
	}
	return posts[:end]
}

// FreshAuthoredPage returns those of the fresh posts that the account made,
// oldest first, and continues after all of them.
func FreshAuthoredPage(input AuthoredPostRequest, fresh []AuthoredPost, own func(AuthoredPost) bool) AuthoredPostPage {
	kept := slices.DeleteFunc(slices.Clone(fresh), func(p AuthoredPost) bool { return !own(p) })
	page := authoredList(input, kept, timedPosition)
	if len(fresh) > 0 {
		page.seen(timedPosition(fresh[0]))
	}
	return page
}

// Continue after the newest thing a complete read saw, such as a reply, and not
// only after the newest post it returned. Otherwise a long thread would be read
// again each time and hide what follows it.
func (page *AuthoredPostPage) seen(newest string) {
	if !page.More && newest != "" {
		page.Next = newest
	}
}

// The caller has verified the author of each candidate. Only a chain of
// actual reply edges back to this root proves membership in the thread.
func authoredThread(root AuthoredPost, replies []AuthoredPost, input AuthoredPostRequest) []AuthoredPost {
	root.RootID = root.ID
	parts := []AuthoredPost{root}
	parents := make(map[string]string)
	children := make(map[string][]AuthoredPost)
	for _, p := range replies {
		if p.ParentID != "" && p.Kind != AuthoredReply && p.Kind != AuthoredRepost {
			children[p.ParentID] = append(children[p.ParentID], p)
		}
	}
	for i := 0; i < len(parts); i++ {
		p := parts[i]
		parents[p.ID] = p.ID
		next := children[p.ID]
		for _, alias := range p.Aliases {
			parents[alias] = p.ID
			next = append(next, children[alias]...)
		}
		slices.SortStableFunc(next, func(a, b AuthoredPost) int { return a.CreatedAt.Compare(b.CreatedAt) })
		for _, reply := range next {
			if reply.ID == "" || parents[reply.ID] != "" || (reply.RootID != "" && parents[reply.RootID] != root.ID) {
				continue
			}
			if input.MaxPosts > 0 && len(parts) >= input.MaxPosts {
				parts[0].OtherParts = append(parts[0].OtherParts, "a longer thread")
				return parts
			}
			parents[reply.ID] = reply.ID
			reply.RootID, reply.ParentID = root.ID, p.ID
			parts = append(parts, reply)
		}
	}
	return parts
}

type authoredSpan struct {
	start, end  int
	replacement string
	mention     *AuthoredMention
}

// Facets and entities point into the original text. Write once in source
// order so replacements and entity decoding also move later mention spans.
func (p *AuthoredPost) rewrite(spans []authoredSpan, decode func(string) string) {
	slices.SortStableFunc(spans, func(a, b authoredSpan) int { return cmp.Compare(a.start, b.start) })
	var out strings.Builder
	at := 0
	for _, s := range spans {
		if s.start < at || s.end <= s.start || s.end > len(p.Text) || !utf8.RuneStart(p.Text[s.start]) || (s.end < len(p.Text) && !utf8.RuneStart(p.Text[s.end])) {
			p.OtherParts = append(p.OtherParts, "an unreadable link or mention")
			continue
		}
		out.WriteString(decode(p.Text[at:s.start]))
		if s.mention != nil {
			m := *s.mention
			m.Start = out.Len()
			out.WriteString(decode(p.Text[s.start:s.end]))
			m.End = out.Len()
			m.Handle = strings.TrimPrefix(out.String()[m.Start:m.End], "@")
			p.Mentions = append(p.Mentions, m)
		} else {
			out.WriteString(s.replacement)
		}
		at = s.end
	}
	out.WriteString(decode(p.Text[at:]))
	p.Text = out.String()
}

func (p *AuthoredPost) card(address string) {
	if address != "" && !strings.Contains(p.Text, address) {
		p.LinkURL = address
	}
}
