package publicationdiscovery

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/netguard"
)

const (
	maxResultLimit             = 8
	maxFocusCharacters         = 1_000
	maxAudienceCharacters      = 500
	maxVoiceContextBytes       = 64 * 1_024
	maxRecentPublications      = 30
	maxRecentSummaryCharacters = 800
	maxTopicCharacters         = 120
	maxGeneratedOutputBytes    = 128 * 1_024
	maxOpportunityTitle        = 160
	maxOpportunityReason       = 600
	maxHookCharacters          = 280
	maxSources                 = 5
	maxSourceTitle             = 240
	maxSourcePublisher         = 160
	maxSourceSupport           = 500
	maxSourceURL               = 2_048
	maxSignalAgeDays           = 30
)

// Discovery plans content for the same destinations as publishing. DevNull is
// an operator test sink, not a content audience.
var nativePlatforms = func() map[string]struct{} {
	platforms := make(map[string]struct{})
	for _, capability := range capabilities.All() {
		if capability.Provider != capabilities.ProviderDevNull {
			platforms[capability.Provider] = struct{}{}
		}
	}
	return platforms
}()

//nolint:gocyclo // Discovery input has independent privacy, freshness, and platform bounds.
func validateAndNormalizeInput(input Input, now time.Time) (Input, error) {
	input.Platforms = append([]string(nil), input.Platforms...)
	input.RecentPublications = append([]RecentPublicationSummary(nil), input.RecentPublications...)
	for index := range input.RecentPublications {
		input.RecentPublications[index].Platforms = append([]string(nil), input.RecentPublications[index].Platforms...)
		input.RecentPublications[index].Topics = append([]string(nil), input.RecentPublications[index].Topics...)
	}
	input.Focus = strings.TrimSpace(input.Focus)
	input.Audience = strings.TrimSpace(input.Audience)
	input.Voice.Name = strings.TrimSpace(input.Voice.Name)
	if input.Voice.Name == "" {
		return Input{}, invalidInput("voice name is required")
	}
	if utf8.RuneCountInString(input.Focus) > maxFocusCharacters {
		return Input{}, invalidInput("focus exceeds 1000 characters")
	}
	if utf8.RuneCountInString(input.Audience) > maxAudienceCharacters {
		return Input{}, invalidInput("audience exceeds 500 characters")
	}
	voice, err := json.Marshal(input.Voice)
	if err != nil || len(voice) > maxVoiceContextBytes {
		return Input{}, invalidInput("voice context exceeds its safe limit")
	}
	if input.Limit == 0 {
		input.Limit = defaultResultLimit
	}
	if input.Limit < 1 || input.Limit > maxResultLimit {
		return Input{}, invalidInput("limit must be between 1 and 8")
	}
	if len(input.Platforms) == 0 || len(input.Platforms) > MaxPlatforms {
		return Input{}, invalidInput("platforms must contain 1 to 32 supported destinations")
	}
	seenPlatforms := make(map[string]struct{}, len(input.Platforms))
	for index, platform := range input.Platforms {
		platform = strings.ToLower(strings.TrimSpace(platform))
		if _, supported := nativePlatforms[platform]; !supported {
			return Input{}, invalidInput("platforms contain an unsupported destination")
		}
		if _, duplicate := seenPlatforms[platform]; duplicate {
			return Input{}, invalidInput("platforms must be unique")
		}
		seenPlatforms[platform] = struct{}{}
		input.Platforms[index] = platform
	}
	if len(input.RecentPublications) > maxRecentPublications {
		return Input{}, invalidInput("recent_publications exceeds 30 items")
	}
	for index := range input.RecentPublications {
		recent := &input.RecentPublications[index]
		recent.Summary = strings.TrimSpace(recent.Summary)
		if recent.PublishedAt.IsZero() || recent.PublishedAt.After(now.Add(24*time.Hour)) {
			return Input{}, invalidInput("recent_publications contains an invalid published_at")
		}
		if recent.Summary == "" || utf8.RuneCountInString(recent.Summary) > maxRecentSummaryCharacters {
			return Input{}, invalidInput("recent_publications contains an invalid summary")
		}
		var err error
		recent.Platforms, err = normalizeRecentValues(recent.Platforms, maxTopicCharacters, true)
		if err != nil {
			return Input{}, err
		}
		recent.Topics, err = normalizeRecentValues(recent.Topics, maxTopicCharacters, false)
		if err != nil {
			return Input{}, err
		}
	}
	return input, nil
}

func normalizeRecentValues(values []string, maxCharacters int, platforms bool) ([]string, error) {
	seen := make(map[string]struct{}, len(values))
	for index, value := range values {
		value = strings.TrimSpace(value)
		if platforms {
			value = strings.ToLower(value)
			if _, supported := nativePlatforms[value]; !supported {
				return nil, invalidInput("recent_publications contains an unsupported platform")
			}
		}
		if value == "" || utf8.RuneCountInString(value) > maxCharacters {
			return nil, invalidInput("recent_publications contains invalid context")
		}
		key := strings.ToLower(value)
		if _, duplicate := seen[key]; duplicate {
			return nil, invalidInput("recent_publications context values must be unique")
		}
		seen[key] = struct{}{}
		values[index] = value
	}
	return values, nil
}

func decodeStrictOutput(text string, target any) error {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || len(trimmed) > maxGeneratedOutputBytes {
		return ErrInvalidOutput
	}
	decoder := json.NewDecoder(bytes.NewBufferString(trimmed))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return ErrInvalidOutput
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return ErrInvalidOutput
	}
	return nil
}

// dropReason says why an idea or one of its sources was left out. Codes are
// safe to log; they never carry generated or fetched text.
type dropReason string

const (
	dropUnreadableReply  dropReason = "unreadable_reply"
	dropUnreadableIdea   dropReason = "unreadable_idea"
	dropOverLimit        dropReason = "over_limit"
	dropText             dropReason = "missing_or_long_text"
	dropRepeatedTitle    dropReason = "repeated_title"
	dropStaleSignal      dropReason = "signal_not_current"
	dropUnaskedEvidence  dropReason = "evidence_without_search"
	dropSourceText       dropReason = "source_missing_text"
	dropSourceURL        dropReason = "source_unsafe_url"
	dropSourceDate       dropReason = "source_odd_date"
	dropSourceOverBudget dropReason = "source_not_from_search"
	dropPageUnavailable  dropReason = "source_page_unavailable"
	dropNoRecentSource   dropReason = "no_recent_source"
)

type opportunityParser struct {
	input      Input
	now        time.Time
	webSearch  bool
	titles     map[string]struct{}
	sourceURLs map[string]struct{}
	dropped    []dropReason
}

// parseOpportunities checks each idea on its own, so one flawed idea never
// costs the others. Cited pages still have to be loaded afterwards.
func parseOpportunities(text string, input Input, now time.Time, webSearch bool) ([]Opportunity, []dropReason) {
	var reply struct {
		Opportunities []json.RawMessage `json:"opportunities"`
	}
	if err := decodeStrictOutput(text, &reply); err != nil || len(reply.Opportunities) == 0 {
		return nil, []dropReason{dropUnreadableReply}
	}
	parser := opportunityParser{
		input: input, now: now, webSearch: webSearch,
		titles: make(map[string]struct{}), sourceURLs: make(map[string]struct{}),
	}
	opportunities := make([]Opportunity, 0, len(reply.Opportunities))
	for _, raw := range reply.Opportunities {
		if len(opportunities) == input.Limit {
			parser.drop(dropOverLimit)
			break
		}
		var generated generatedOpportunity
		if err := decodeStrictOutput(string(raw), &generated); err != nil {
			parser.drop(dropUnreadableIdea)
			continue
		}
		opportunity, reason := parser.opportunity(generated)
		if reason != "" {
			parser.drop(reason)
			continue
		}
		opportunities = append(opportunities, opportunity)
	}
	return opportunities, parser.dropped
}

func (parser *opportunityParser) drop(reason dropReason) {
	parser.dropped = append(parser.dropped, reason)
}

func (parser *opportunityParser) opportunity(generated generatedOpportunity) (Opportunity, dropReason) {
	title, titleErr := requiredText(generated.Title, maxOpportunityTitle)
	whyItFits, fitsErr := requiredText(generated.WhyItFits, maxOpportunityReason)
	whyNow, nowErr := requiredText(generated.WhyNow, maxOpportunityReason)
	hook, hookErr := requiredText(generated.Hook, maxHookCharacters)
	if errors.Join(titleErr, fitsErr, nowErr, hookErr) != nil {
		return Opportunity{}, dropText
	}
	titleKey := strings.ToLower(title)
	if _, duplicate := parser.titles[titleKey]; duplicate {
		return Opportunity{}, dropRepeatedTitle
	}
	signalDate, sources, reason := parser.evidence(generated)
	if reason != "" {
		return Opportunity{}, reason
	}
	parser.titles[titleKey] = struct{}{}
	return Opportunity{
		Title: title, WhyItFits: whyItFits, WhyNow: whyNow, SignalDate: signalDate, Hook: hook, Sources: sources,
	}, ""
}

func (parser *opportunityParser) evidence(generated generatedOpportunity) (string, []SourceCitation, dropReason) {
	if !parser.webSearch {
		if generated.SignalDate != "" || len(generated.Sources) != 0 {
			return "", nil, dropUnaskedEvidence
		}
		return "", nil, ""
	}
	date, err := currentDate(generated.SignalDate, parser.now)
	if err != nil {
		return "", nil, dropStaleSignal
	}
	seen := make(map[string]struct{}, len(generated.Sources))
	sources := make([]SourceCitation, 0, len(generated.Sources))
	for _, candidate := range generated.Sources {
		if len(sources) == maxSources {
			break
		}
		source, reason := parser.source(candidate)
		if reason != "" {
			parser.drop(reason)
			continue
		}
		if _, duplicate := seen[source.URL]; duplicate {
			continue
		}
		seen[source.URL] = struct{}{}
		sources = append(sources, source)
	}
	if !hasRecentSource(sources, parser.now) {
		return "", nil, dropNoRecentSource
	}
	return date, sources, ""
}

func (parser *opportunityParser) source(source SourceCitation) (SourceCitation, dropReason) {
	title, titleErr := requiredText(source.Title, maxSourceTitle)
	publisher, publisherErr := requiredText(source.Publisher, maxSourcePublisher)
	supports, supportsErr := requiredText(source.Supports, maxSourceSupport)
	if errors.Join(titleErr, publisherErr, supportsErr) != nil {
		return SourceCitation{}, dropSourceText
	}
	sourceURL, err := normalizeCitationURL(source.URL)
	if err != nil {
		return SourceCitation{}, dropSourceURL
	}
	publishedAt, err := parseDate(source.PublishedAt)
	if err != nil || publishedAt.After(startOfDay(parser.now)) {
		return SourceCitation{}, dropSourceDate
	}
	// The search returned a bounded number of pages, so any beyond that were made up.
	if _, known := parser.sourceURLs[sourceURL]; !known && len(parser.sourceURLs) == webSearchMaxTotalResults {
		return SourceCitation{}, dropSourceOverBudget
	}
	parser.sourceURLs[sourceURL] = struct{}{}
	return SourceCitation{
		Title: title, URL: sourceURL, Publisher: publisher,
		PublishedAt: publishedAt.Format(time.DateOnly), Supports: supports, Primary: source.Primary,
	}, ""
}

// hasRecentSource reports whether a current page backs the idea. A recent
// report counts too: Primary keeps saying whether it comes from the source itself.
func hasRecentSource(sources []SourceCitation, now time.Time) bool {
	for _, source := range sources {
		if _, err := currentDate(source.PublishedAt, now); err == nil {
			return true
		}
	}
	return false
}

func currentDate(raw string, now time.Time) (string, error) {
	date, err := parseDate(raw)
	if err != nil {
		return "", err
	}
	today := startOfDay(now)
	if date.Before(today.AddDate(0, 0, -maxSignalAgeDays)) || date.After(today) {
		return "", errors.New("date is not current")
	}
	return date.Format(time.DateOnly), nil
}

func parseDate(raw string) (time.Time, error) {
	return time.Parse(time.DateOnly, strings.TrimSpace(raw))
}

func startOfDay(value time.Time) time.Time {
	value = value.UTC()
	return time.Date(value.Year(), value.Month(), value.Day(), 0, 0, 0, 0, time.UTC)
}

//nolint:gocyclo // URL normalization deliberately fails closed across every unsafe host and scheme form.
func normalizeCitationURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxSourceURL || strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return "", errors.New("invalid URL")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil {
		return "", errors.New("invalid URL")
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", errors.New("invalid URL")
	}
	if port := parsed.Port(); port != "" && (parsed.Scheme != "http" || port != "80") && (parsed.Scheme != "https" || port != "443") {
		return "", errors.New("invalid URL")
	}
	host := strings.ToLower(strings.TrimSuffix(parsed.Hostname(), "."))
	if host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") || strings.HasSuffix(host, ".home.arpa") {
		return "", errors.New("invalid URL")
	}
	if ip := net.ParseIP(host); ip != nil && !netguard.IsPublicAddress(ip) {
		return "", errors.New("invalid URL")
	}
	parsed.Fragment = ""
	return parsed.String(), nil
}

func requiredText(value string, maxCharacters int) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" || utf8.RuneCountInString(value) > maxCharacters {
		return "", errors.New("invalid text")
	}
	return value, nil
}

func invalidInput(message string) error {
	return fmt.Errorf("%w: %s", ErrInvalidInput, message)
}

func invalidOutput(message string) error {
	return fmt.Errorf("%w: %s", ErrInvalidOutput, message)
}
