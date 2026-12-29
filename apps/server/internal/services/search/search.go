// Package search answers one question over everything a workspace holds: its
// posts, what people wrote back, notes, links, media and accounts.
//
// PostgreSQL finds the candidates with the shared text indexes. This package
// ranks them and quotes the words around each match, so both the order and the
// quote are the same on every database.
package search

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/openpost/backend/internal/textsearch"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

type Kind string

const (
	KindPost    Kind = "post"
	KindMessage Kind = "message"
	KindNote    Kind = "note"
	KindLink    Kind = "link"
	KindMedia   Kind = "media"
	KindAccount Kind = "account"
)

// Kinds are every kind, in the order equal groups are listed.
var Kinds = []Kind{KindPost, KindMessage, KindNote, KindLink, KindMedia, KindAccount}

const (
	SortBest   = "best"
	SortNewest = "newest"
)

// CandidateLimit bounds one kind. A word so common that more rows hold it is
// answered from the newest of them.
const CandidateLimit = 200

// Where a match was found.
const (
	PlaceText    = "text"
	PlaceTitle   = "title"
	PlaceThread  = "thread"
	PlaceVersion = "version"
	PlacePerson  = "person"
	PlaceDraft   = "draft"
	PlaceSource  = "source"
	PlaceAddress = "address"
	PlaceTag     = "tag"
	PlaceAltText = "alt_text"
	PlaceName    = "name"
)

// Access is what the caller may read, decided by the handler with the rules of
// the direct reads.
type Access struct {
	// ReviewerID confines the caller to the posts in their review scope.
	ReviewerID string
	// Edit includes working notes, which belong to editors.
	Edit bool
	// Accounts confines an external application to the accounts it was granted.
	// Nil means every account.
	Accounts map[string]struct{}
}

func (access Access) allows(accountID string) bool {
	_, granted := access.Accounts[accountID]
	return granted || access.Accounts == nil
}

type Query struct {
	WorkspaceID string
	Text        string
	Kinds       []Kind
	Platform    string
	From        time.Time
	Before      time.Time
	Sort        string
	Limit       int
}

type Findings struct {
	Close  bool           `json:"close" doc:"Nothing holds these exact words, so the results hold words that start alike"`
	Groups []FindingGroup `json:"groups" nullable:"false" doc:"One group for each kind with a result, best group first"`
}

type FindingGroup struct {
	Kind    Kind      `json:"kind" enum:"post,message,note,link,media,account"`
	Total   int       `json:"total" doc:"Results of this kind, up to 200"`
	More    bool      `json:"more" doc:"More than 200 matched. The newest 200 were ranked."`
	Results []Finding `json:"results" nullable:"false"`
}

type Finding struct {
	Kind       Kind                    `json:"kind" enum:"post,message,note,link,media,account"`
	ID         string                  `json:"id"`
	Title      string                  `json:"title" dir:"auto" doc:"The post's first line, the person's name, the link's title or the file's name"`
	Excerpt    []textsearch.QuotedText `json:"excerpt" nullable:"false" doc:"The words around the match, in order"`
	Place      string                  `json:"place" enum:"text,title,thread,version,person,draft,source,address,tag,alt_text,name" doc:"Where the match is: thread is a later part of a post and version is the text of one network"`
	Part       int                     `json:"part,omitempty" doc:"The part of the thread, counted from 1"`
	Version    string                  `json:"version,omitempty" doc:"The network whose own text matched"`
	OccurredAt time.Time               `json:"occurred_at" doc:"When it went out, is planned to go out, arrived or was saved"`
	Platforms  []string                `json:"platforms,omitempty" doc:"Networks of the post, or the network of the message or account"`
	Status     string                  `json:"status,omitempty" doc:"Status of the post or link"`
	MediaID    string                  `json:"media_id,omitempty" doc:"The picture or video to show"`
	MediaType  string                  `json:"media_type,omitempty" enum:"image,video,audio,document"`
	Metric     *FindingMetric          `json:"metric,omitempty" doc:"Stored result of a published post. Omitted when nothing was measured."`
	Message    *FindingMessage         `json:"message,omitempty"`
	Link       *FindingLink            `json:"link,omitempty"`
	AvatarURL  string                  `json:"avatar_url,omitempty"`

	score      float64
	renditions map[string]string
}

type FindingMetric struct {
	Kind  string `json:"kind" enum:"views,engagements"`
	Value int64  `json:"value"`
}

type FindingMessage struct {
	Type           string `json:"type" enum:"comment,mention,review,direct"`
	Handle         string `json:"handle,omitempty"`
	Own            bool   `json:"own" doc:"Written from a connected account"`
	ConversationID string `json:"conversation_id,omitempty" doc:"The direct conversation"`
	AccountID      string `json:"account_id"`
}

type FindingLink struct {
	ShortURL    string `json:"short_url"`
	Destination string `json:"destination"`
	Clicks      int64  `json:"clicks" doc:"Stored clicks in the last 30 days"`
}

type Service struct {
	db  *bun.DB
	now func() time.Time
}

func New(db *bun.DB) *Service { return &Service{db: db, now: time.Now} }

// Search reads stored state only. Nothing here calls a network.
func (s *Service) Search(ctx context.Context, access Access, query Query) (Findings, error) {
	answer := Findings{Groups: []FindingGroup{}}
	terms := textsearch.Parse(query.Text)
	if terms.Empty() {
		return answer, nil
	}
	groups, err := s.groups(ctx, access, query, terms)
	if err != nil {
		return answer, err
	}
	if len(groups) == 0 {
		if near := terms.Shortened(); near != "" {
			query.Text = near
			if groups, err = s.groups(ctx, access, query, textsearch.Parse(near)); err != nil {
				return answer, err
			}
			answer.Close = len(groups) > 0
		}
	}
	answer.Groups = append(answer.Groups, groups...)
	return answer, nil
}

// Renditions names the networks' copies of a found post, to read its results.
func (r Finding) Renditions() map[string]string { return r.renditions }

const searchFanoutLimit = 4

func (s *Service) readKind(ctx context.Context, kind Kind, access Access, query Query) ([]candidate, error) {
	switch kind {
	case KindPost:
		return s.posts(ctx, access, query)
	case KindMessage:
		return s.messages(ctx, access, query)
	case KindNote:
		return s.notes(ctx, access, query)
	case KindLink:
		return s.links(ctx, access, query)
	case KindMedia:
		return s.media(ctx, access, query)
	case KindAccount:
		return s.accounts(ctx, access, query)
	default:
		return nil, nil
	}
}

func (s *Service) groupForKind(ctx context.Context, kind Kind, access Access, query Query, terms textsearch.Terms, now time.Time) (FindingGroup, bool, error) {
	candidates, err := s.readKind(ctx, kind, access, query)
	if err != nil {
		return FindingGroup{}, false, fmt.Errorf("search %s: %w", kind, err)
	}
	group := FindingGroup{Kind: kind, More: len(candidates) > CandidateLimit}
	for _, item := range candidates[:min(len(candidates), CandidateLimit)] {
		if result, found := item.answer(terms, now); found {
			group.Results = append(group.Results, result)
		}
	}
	if len(group.Results) == 0 {
		return FindingGroup{}, false, nil
	}
	group.Total = len(group.Results)
	slices.SortStableFunc(group.Results, order(query.Sort))
	group.Results = group.Results[:min(len(group.Results), limitOr(query.Limit))]
	return group, true, nil
}

func (s *Service) groups(ctx context.Context, access Access, query Query, terms textsearch.Terms) ([]FindingGroup, error) {
	active := make([]Kind, 0, len(Kinds))
	for _, kind := range Kinds {
		if (len(query.Kinds) > 0 && !slices.Contains(query.Kinds, kind)) || !readable(access, query, kind) {
			continue
		}
		active = append(active, kind)
	}
	if len(active) == 0 {
		return []FindingGroup{}, nil
	}
	now := s.now()
	if len(active) == 1 {
		group, ok, err := s.groupForKind(ctx, active[0], access, query, terms, now)
		if err != nil {
			return nil, err
		}
		if !ok {
			return []FindingGroup{}, nil
		}
		return []FindingGroup{group}, nil
	}

	slotGroups := make([]FindingGroup, len(active))
	slotOK := make([]bool, len(active))
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(searchFanoutLimit)
	for i, kind := range active {
		g.Go(func() error {
			group, ok, err := s.groupForKind(gctx, kind, access, query, terms, now)
			if err != nil {
				return err
			}
			slotGroups[i] = group
			slotOK[i] = ok
			return nil
		})
	}
	if err := g.Wait(); err != nil {
		return nil, err
	}

	groups := make([]FindingGroup, 0, len(active))
	for i := range active {
		if slotOK[i] {
			groups = append(groups, slotGroups[i])
		}
	}
	slices.SortStableFunc(groups, func(a, b FindingGroup) int { return order(query.Sort)(a.Results[0], b.Results[0]) })
	return groups, nil
}

func limitOr(limit int) int {
	if limit <= 0 || limit > CandidateLimit {
		return CandidateLimit
	}
	return limit
}

// readable reports whether the caller and the filters leave a kind to search.
func readable(access Access, query Query, kind Kind) bool {
	if access.ReviewerID != "" && kind != KindPost {
		return false
	}
	switch kind {
	case KindNote:
		return access.Edit && access.Accounts == nil && query.Platform == ""
	case KindLink, KindMedia:
		return query.Platform == ""
	case KindAccount:
		return query.From.IsZero() && query.Before.IsZero()
	default:
		return true
	}
}

func order(sort string) func(a, b Finding) int {
	return func(a, b Finding) int {
		if sort != SortNewest {
			if byScore := cmp.Compare(b.score, a.score); byScore != 0 {
				return byScore
			}
		}
		return cmp.Or(b.OccurredAt.Compare(a.OccurredAt), strings.Compare(a.ID, b.ID))
	}
}

// candidate is a row the index returned, with the texts a person would see it by.
type candidate struct {
	Finding
	fields []field
}

type field struct {
	text    string
	place   string
	part    int
	version string
	// weight orders places that match equally well. 0 means 1.
	weight float64
	// quiet fields identify a result without being worth quoting.
	quiet bool
}

func (f field) find(terms textsearch.Terms) textsearch.Found {
	switch f.place {
	case PlaceName, PlacePerson, PlaceTag:
		return terms.FindInside(f.text)
	}
	return terms.Find(f.text)
}

// answer scores a candidate by its best field and quotes it. It reports false
// when no text the caller may see holds the words.
func (c candidate) answer(terms textsearch.Terms, now time.Time) (Finding, bool) {
	best, quoted := -1, textsearch.Found{}
	score := 0.0
	partial, partialHits := -1, 0
	finds := make([]textsearch.Found, len(c.fields))
	for index, field := range c.fields {
		finds[index] = field.find(terms)
		weight := cmp.Or(field.weight, 1)
		if value := finds[index].Score * weight; value > score {
			best, score, quoted = index, value, finds[index]
		}
		if hits := finds[index].Hits(); hits > partialHits {
			partial, partialHits = index, hits
		}
	}
	if best < 0 {
		// The words are spread over several fields, or the query offers a choice.
		if partial < 0 {
			return Finding{}, false
		}
		best, score, quoted = partial, 0.3, finds[partial]
	}
	result := c.Finding
	place := c.fields[best]
	result.Place, result.Part, result.Version = place.place, place.part, place.version
	if place.quiet {
		quoted = textsearch.Found{}
		for index, field := range c.fields {
			if !field.quiet && strings.TrimSpace(field.text) != "" {
				quoted = finds[index]
				break
			}
		}
	}
	result.Excerpt = quoted.Excerpt()
	result.score = score + recency(result.OccurredAt, now)
	return result, true
}

// recency settles near ties: today adds 0.15 and a year ago adds a fifth of it.
func recency(at, now time.Time) float64 {
	if at.IsZero() {
		return 0
	}
	days := max(0, now.Sub(at).Hours()/24)
	return 0.15 / (1 + days/90)
}

// between keeps the rows of the asked period.
func between(q *bun.SelectQuery, column string, query Query) *bun.SelectQuery {
	if !query.From.IsZero() {
		q = q.Where(column+" >= ?", query.From.UTC())
	}
	if !query.Before.IsZero() {
		q = q.Where(column+" < ?", query.Before.UTC())
	}
	return q.OrderExpr(column + " DESC").Limit(CandidateLimit + 1)
}

func grantedIDs(access Access) []string {
	ids := make([]string, 0, len(access.Accounts))
	for id := range access.Accounts {
		ids = append(ids, id)
	}
	return append(ids, "")
}
