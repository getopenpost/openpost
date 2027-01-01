// Package scratchpad owns editor-only working material and tentative dates.
// A publication is created only by the explicit draft handoff.
package scratchpad

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/openpost/backend/internal/weblink"
)

var (
	ErrInvalid   = errors.New("invalid Scratchpad input")
	ErrNotFound  = errors.New("could not find the Scratchpad item")
	ErrConflict  = errors.New("the Scratchpad item changed, reload it before saving")
	ErrForbidden = errors.New("workspace editor access is required for Scratchpad")
)

//nolint:revive // Huma uses the type name in the shared OpenAPI schema registry.
type ScratchpadItem struct {
	ID             string       `json:"id"`
	WorkspaceID    string       `json:"workspace_id"`
	Text           string       `json:"text"`
	SourceURL      weblink.Link `json:"source_url"`
	SourceAuthor   string       `json:"source_author"`
	SourceExcerpt  string       `json:"source_excerpt"`
	MediaIDs       []string     `json:"media_ids" bun:"media_ids"`
	PlannedDate    string       `json:"planned_date"`
	DraftText      string       `json:"draft_text"`
	VoiceProfileID string       `json:"voice_profile_id"`
	ReferenceIDs   []string     `json:"reference_ids" bun:"reference_ids"`
	Revision       int          `json:"revision"`
	PublicationID  string       `json:"publication_id,omitempty"`
	CreatedAt      time.Time    `json:"created_at"`
	UpdatedAt      time.Time    `json:"updated_at"`
}

//nolint:revive // Huma uses the type name in the shared OpenAPI schema registry.
type ScratchpadInput struct {
	WorkspaceID      string   `json:"workspace_id" minLength:"1"`
	Text             string   `json:"text,omitempty" maxLength:"50000" doc:"Working note visible only to Workspace editors and admins"`
	SourceURL        string   `json:"source_url,omitempty" maxLength:"4096" doc:"Reference URL, never attached to a post"`
	SourceAuthor     string   `json:"source_author,omitempty" maxLength:"500"`
	SourceExcerpt    string   `json:"source_excerpt,omitempty" maxLength:"50000"`
	MediaIDs         []string `json:"media_ids,omitempty" maxItems:"32" doc:"Reference media, never attached to a post"`
	PlannedDate      string   `json:"planned_date,omitempty" doc:"Tentative date YYYY-MM-DD or empty. Does not schedule a post."`
	DraftText        string   `json:"draft_text,omitempty" maxLength:"50000" doc:"Only this field becomes post content when explicitly handed off"`
	VoiceProfileID   string   `json:"voice_profile_id,omitempty"`
	ReferenceIDs     []string `json:"reference_ids,omitempty" maxItems:"32"`
	ExpectedRevision int      `json:"expected_revision,omitempty" minimum:"1" doc:"Required when replacing an existing item"`
}

//nolint:revive // Huma uses the type name in the shared OpenAPI schema registry.
type ScratchpadPlanChange struct {
	ID               string `json:"id" minLength:"1"`
	ExpectedRevision int    `json:"expected_revision" minimum:"1"`
	PlannedDate      string `json:"planned_date" doc:"YYYY-MM-DD or empty to clear"`
}

//nolint:revive // Huma uses the type name in the shared OpenAPI schema registry.
type ScratchpadPage struct {
	Items []ScratchpadItem `json:"items"`
	Total int              `json:"total"`
}

type Page = ScratchpadPage

func validDate(value string) bool {
	if value == "" {
		return true
	}
	d, err := time.Parse(time.DateOnly, value)
	return err == nil && d.Year() > 0
}

func (in ScratchpadInput) hasContent() bool {
	return strings.TrimSpace(in.Text) != "" || strings.TrimSpace(in.DraftText) != "" ||
		in.SourceURL != "" || strings.TrimSpace(in.SourceExcerpt) != "" ||
		len(in.MediaIDs) > 0 || len(in.ReferenceIDs) > 0
}

func (in ScratchpadInput) validate(id string) error {
	if !in.hasContent() {
		return fmt.Errorf("%w: add a note, draft or source", ErrInvalid)
	}
	if !validDate(in.PlannedDate) {
		return fmt.Errorf("%w: planned_date must be YYYY-MM-DD or empty", ErrInvalid)
	}
	if in.SourceURL != "" {
		parsed, err := url.Parse(in.SourceURL)
		if err != nil || parsed.Hostname() == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil {
			return fmt.Errorf("%w: expected an HTTP or HTTPS source URL", ErrInvalid)
		}
	}
	if utf8.RuneCountInString(in.Text) > 50000 || utf8.RuneCountInString(in.DraftText) > 50000 || utf8.RuneCountInString(in.SourceExcerpt) > 50000 || utf8.RuneCountInString(in.SourceAuthor) > 500 || utf8.RuneCountInString(in.SourceURL) > 4096 {
		return fmt.Errorf("%w: text or attribution exceeds the field limit", ErrInvalid)
	}
	return in.validateSourceIDs(id)
}

func (in ScratchpadInput) validateSourceIDs(id string) error {
	for _, ids := range [][]string{in.MediaIDs, in.ReferenceIDs} {
		if len(ids) > 32 {
			return fmt.Errorf("%w: select up to 32 sources", ErrInvalid)
		}
		seen := make(map[string]bool, len(ids))
		for _, value := range ids {
			if strings.TrimSpace(value) == "" || value == id || seen[value] {
				return fmt.Errorf("%w: invalid or duplicate source", ErrInvalid)
			}
			seen[value] = true
		}
	}
	return nil
}
