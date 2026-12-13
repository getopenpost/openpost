package trackedlinks

import (
	"net"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/netguard"
	"golang.org/x/net/idna"
	"golang.org/x/net/publicsuffix"
)

const (
	maxDestinationLength = 4096
	maxTitleLength       = 200
	maxCampaignLength    = 100
	maxTags              = 20
	maxTagLength         = 50
	maxTargets           = 10
)

var slugPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$`)

// localSuffixes never resolve on the public internet.
var localSuffixes = []string{"localhost", "local", "internal", "lan", "home", "corp", "intranet", "home.arpa", "test", "invalid", "onion"}

// routing is the part of a link that decides where a visitor lands.
type routing struct {
	destination     string
	nextDestination string
	switchAt        *time.Time
	targets         []models.TrackedLinkTarget
}

func storedRouting(link models.TrackedLink) routing {
	return routing{link.Destination, link.NextDestination, link.SwitchAt, link.Targets}
}

func (r routing) equal(other routing) bool {
	return r.destination == other.destination && r.nextDestination == other.nextDestination &&
		sameTime(r.switchAt, other.switchAt) && slices.Equal(r.targets, other.targets)
}

func (r routing) urls() []string {
	urls := []string{r.destination}
	if r.nextDestination != "" {
		urls = append(urls, r.nextDestination)
	}
	for _, target := range r.targets {
		urls = append(urls, target.URL)
	}
	return urls
}

func sameTime(a, b *time.Time) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.Equal(*b)
}

func parseRouting(input TrackedLinkInput) (routing, error) {
	result := routing{destination: strings.TrimSpace(input.Destination), nextDestination: strings.TrimSpace(input.NextDestination), targets: []models.TrackedLinkTarget{}}
	switchAt, err := parseTime("switch_at", input.SwitchAt)
	if err != nil {
		return routing{}, err
	}
	result.switchAt = switchAt
	for _, target := range input.Targets {
		result.targets = append(result.targets, models.TrackedLinkTarget{URL: strings.TrimSpace(target.URL), Weight: target.Weight})
	}
	return result, nil
}

// validate checks the shape of a new routing choice and returns the hosts it
// points at. It never contacts a destination.
func (r routing) validate(now time.Time) ([]string, error) {
	if (r.nextDestination == "") != (r.switchAt == nil) {
		return nil, invalid("Set both the next destination and the time it takes over")
	}
	if r.switchAt != nil && !r.switchAt.After(now) {
		return nil, invalid("Choose a future time for the destination change")
	}
	if r.switchAt != nil && len(r.targets) > 0 {
		return nil, invalid("Use either split destinations or a scheduled change, not both")
	}
	if count := len(r.targets); count == 1 || count > maxTargets {
		return nil, invalid("Split a link between 2 and 10 destinations")
	}
	seen := map[string]struct{}{}
	for _, target := range r.targets {
		if target.Weight < 1 || target.Weight > 100 {
			return nil, invalid("Give each split destination a weight from 1 to 100")
		}
		if _, duplicate := seen[target.URL]; duplicate {
			return nil, invalid("Each split destination must be different")
		}
		seen[target.URL] = struct{}{}
	}
	hosts := []string{}
	for _, raw := range r.urls() {
		host, err := destinationHost(raw)
		if err != nil {
			return nil, err
		}
		hosts = append(hosts, host)
	}
	return hosts, nil
}

// destinationHost accepts public HTTP(S) URLs and returns the normalized host.
func destinationHost(raw string) (string, error) {
	parsed, err := parseDestination(raw)
	if err != nil {
		return "", err
	}
	if ip := net.ParseIP(parsed.Hostname()); ip != nil {
		if !netguard.IsPublicAddress(ip) {
			return "", invalid("Use a public destination URL")
		}
		return ip.String(), nil
	}
	host, err := normalizeHost(parsed.Hostname())
	if err != nil || !publicHostname(host) {
		return "", invalid("Use a public destination URL")
	}
	return host, nil
}

// disguisesURL rejects characters browsers reinterpret. A backslash, for
// example, acts as a slash and can hide the real host.
func disguisesURL(r rune) bool {
	return r == '\\' || unicode.IsControl(r) || unicode.IsSpace(r)
}

func parseDestination(raw string) (*url.URL, error) {
	if raw == "" {
		return nil, invalid("Enter a destination URL")
	}
	if len(raw) > maxDestinationLength {
		return nil, invalid("Use a destination URL of at most 4096 characters")
	}
	if !utf8.ValidString(raw) || strings.ContainsFunc(raw, disguisesURL) {
		return nil, invalid("Remove spaces, backslashes and control characters from the destination URL")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, invalid("Enter a full destination URL starting with https:// or http://")
	}
	if parsed.User != nil {
		return nil, invalid("Remove the username and password from the destination URL")
	}
	if port := parsed.Port(); port != "" {
		if number, err := strconv.Atoi(port); err != nil || number < 1 || number > 65535 {
			return nil, invalid("Use a valid port in the destination URL")
		}
	}
	return parsed, nil
}

func normalizeHost(host string) (string, error) {
	return idna.Lookup.ToASCII(strings.ToLower(strings.TrimSuffix(strings.TrimSpace(host), ".")))
}

func publicHostname(host string) bool {
	dot := strings.LastIndexByte(host, '.')
	if dot < 1 || len(host) > 253 {
		return false
	}
	// A numeric last label, such as 127.1 or 0x7f.1, is an IPv4 address to
	// browsers even though Go does not parse it as one.
	last := host[dot+1:]
	if last == "" || (last[0] >= '0' && last[0] <= '9') {
		return false
	}
	return !slices.ContainsFunc(localSuffixes, func(suffix string) bool {
		return host == suffix || strings.HasSuffix(host, "."+suffix)
	})
}

// brandedHostname accepts a subdomain the Workspace can point here. Apex
// domains cannot hold a CNAME, and wildcards would claim names nobody chose.
func brandedHostname(raw string, cfg Config) (string, error) {
	host, err := normalizeHost(raw)
	if err != nil || !publicHostname(host) || strings.ContainsAny(host, "*_:/") {
		return "", invalid("Enter a subdomain such as go.example.com")
	}
	for _, reserved := range []string{cfg.SharedHost, cfg.CNAME} {
		reserved, _ = normalizeHost(reserved)
		if reserved != "" && (host == reserved || strings.HasSuffix(host, "."+reserved)) {
			return "", invalid("OpenPost uses this hostname. Enter a subdomain you own")
		}
	}
	registrable, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil || registrable == host {
		return "", invalid("Use a subdomain such as go.example.com, not the main domain")
	}
	return host, nil
}

func parseTime(field, raw string) (*time.Time, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(raw))
	if err != nil {
		return nil, invalid(field + " must be an RFC 3339 time with a time zone")
	}
	// PostgreSQL keeps microseconds. Match it so an unchanged value stays equal.
	parsed = parsed.UTC().Truncate(time.Microsecond)
	return &parsed, nil
}

func cleanText(label, value string, limit int) (string, error) {
	value = strings.TrimSpace(value)
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > limit || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", invalid(label + " must be at most " + strconv.Itoa(limit) + " characters on one line")
	}
	return value, nil
}

func cleanTags(values []string) ([]string, error) {
	tags := []string{}
	seen := map[string]struct{}{}
	for _, value := range values {
		tag, err := cleanText("Each tag", value, maxTagLength)
		if err != nil {
			return nil, err
		}
		key := strings.ToLower(tag)
		if _, duplicate := seen[key]; tag == "" || duplicate {
			continue
		}
		seen[key] = struct{}{}
		tags = append(tags, tag)
	}
	if len(tags) > maxTags {
		return nil, invalid("Use at most 20 tags")
	}
	return tags, nil
}

// applyDetails sets the fields that stay editable after a link is locked.
func applyDetails(link *models.TrackedLink, input TrackedLinkInput) (err error) {
	if link.Title, err = cleanText("Title", input.Title, maxTitleLength); err != nil {
		return err
	}
	if link.Campaign, err = cleanText("Campaign", input.Campaign, maxCampaignLength); err != nil {
		return err
	}
	link.Tags, err = cleanTags(input.Tags)
	return err
}
