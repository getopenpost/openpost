// Package websitestart reads a founder's own website and proposes a starting
// brand, voice and first posts from it. It only proposes: callers save what the
// person keeps through the brand kit, Voice Profile and Publication owners.
package websitestart

import (
	"context"
	"errors"

	"github.com/openpost/backend/internal/services/sourcecontext"
)

// Fetcher is the guarded public URL boundary. Production always uses sourcecontext.
type Fetcher interface {
	Fetch(context.Context, string, sourcecontext.FetchOptions) (sourcecontext.Resource, error)
}

// FailureCode names why a site could not be read, for one line of localized copy.
type FailureCode string

const (
	FailureInvalidURL  FailureCode = "invalid_url"
	FailureNotPublic   FailureCode = "not_public"
	FailureBlocked     FailureCode = "blocked"
	FailureNotFound    FailureCode = "not_found"
	FailureLogin       FailureCode = "login"
	FailureProfile     FailureCode = "profile"
	FailureTooLarge    FailureCode = "too_large"
	FailureNotAPage    FailureCode = "not_a_page"
	FailureTimeout     FailureCode = "timeout"
	FailureUnavailable FailureCode = "unavailable"
)

// ReadError is a failure the person can act on. It never carries provider or network text.
type ReadError struct {
	Code  FailureCode
	cause error
}

func (err *ReadError) Error() string { return "website could not be read: " + string(err.Code) }
func (err *ReadError) Unwrap() error { return err.cause }

var errLoginPage = errors.New("page asks for a sign in")

// EventType orders nothing: findings arrive as soon as each is known.
type EventType string

const (
	EventStarted   EventType = "started"
	EventHeartbeat EventType = "heartbeat"
	EventPage      EventType = "page"
	EventLogo      EventType = "logo"
	EventColors    EventType = "colors"
	EventFonts     EventType = "fonts"
	EventPages     EventType = "pages"
	EventVoice     EventType = "voice"
	EventPosts     EventType = "posts"
	EventDone      EventType = "done"
	EventError     EventType = "error"
)

// Event is one line of the reading stream. An event without its finding means
// that the site had none.
type Event struct {
	Type   EventType      `json:"type" enum:"started,heartbeat,page,logo,colors,fonts,pages,voice,posts,done,error" doc:"Event kind"`
	Page   *WebsitePage   `json:"page,omitempty" doc:"What the page says about itself, on page events"`
	Logo   *WebsiteLogo   `json:"logo,omitempty" doc:"Logo found, on logo events"`
	Colors []WebsiteColor `json:"colors,omitempty" doc:"Colors found, strongest first, on colors events"`
	Fonts  []string       `json:"fonts,omitempty" doc:"Font families by name, headings first, on fonts events"`
	Pages  []string       `json:"pages,omitempty" doc:"Addresses of the other pages of the site that were read, on pages events"`
	Voice  *WebsiteVoice  `json:"voice,omitempty" doc:"How the site writes, on voice events"`
	Posts  []WebsitePost  `json:"posts,omitempty" doc:"First posts, on posts events"`
	Code   FailureCode    `json:"code,omitempty" enum:"invalid_url,not_public,blocked,not_found,login,profile,too_large,not_a_page,timeout,unavailable" doc:"Why the site could not be read, on error events"`
}

type WebsitePage struct {
	URL         string `json:"url"`
	Host        string `json:"host"`
	Name        string `json:"name"`
	Headline    string `json:"headline,omitempty"`
	Description string `json:"description,omitempty"`
	Language    string `json:"language,omitempty"`
}

// WebsiteLogo carries a bounded image for review. PNG is re-encoded from decoded
// pixels. SVG is rebuilt from allowed drawing elements and must be rasterized
// before it is uploaded.
type WebsiteLogo struct {
	DataURL  string `json:"data_url"`
	Filename string `json:"filename"`
}

type ColorRole string

const (
	ColorMain       ColorRole = "main"
	ColorAccent     ColorRole = "accent"
	ColorBackground ColorRole = "background"
	ColorText       ColorRole = "text"
)

type WebsiteColor struct {
	Role  ColorRole `json:"role" enum:"main,accent,background,text"`
	Name  string    `json:"name,omitempty" doc:"The site's own name for the color, when it has one"`
	Value string    `json:"value" doc:"Hexadecimal color"`
}

// WebsiteVoice combines what can be counted in the site's text with an optional
// written summary.
type WebsiteVoice struct {
	Summary     string   `json:"summary,omitempty" doc:"One sentence about how the site writes"`
	Sentences   string   `json:"sentences" enum:"short,medium,long" doc:"Measured sentence length"`
	Person      string   `json:"person" enum:"we,i,none" doc:"Who the site speaks as"`
	Emoji       bool     `json:"emoji"`
	Exclamation bool     `json:"exclamation"`
	Examples    []string `json:"examples" doc:"The site's own sentences"`
}

type PostPurpose string

const (
	PurposeWhat     PostPurpose = "what"
	PurposeDetail   PostPurpose = "detail"
	PurposeQuestion PostPurpose = "question"
)

var postPurposes = [...]PostPurpose{PurposeWhat, PurposeDetail, PurposeQuestion}

type WebsitePost struct {
	Purpose PostPurpose `json:"purpose" enum:"what,detail,question"`
	Text    string      `json:"text"`
	Source  string      `json:"source" doc:"The exact line of the site the post comes from"`
	// SourceURL is the page that line is on.
	SourceURL string `json:"source_url" doc:"Address of the page that line is on"`
	Starter   bool   `json:"starter,omitempty" doc:"The text is the site's own words, ready to be rewritten"`
}
