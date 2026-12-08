package providerlimits

import "strings"

// NativeLinkRule describes URL projection and legacy link field normalization.
// Instagram strips stale link fields without projecting a native URL. The
// other providers without stripping rules own their link fields in their
// existing format or adapter.
type NativeLinkRule struct {
	URLSetting       string
	StripStaleFields bool
}

func NativeLinkRuleFor(provider string) NativeLinkRule {
	switch strings.ToLower(strings.TrimSpace(strings.SplitN(provider, ":", 2)[0])) {
	case "x", "threads", "mastodon", "pixelfed", "linkedin", "facebook":
		return NativeLinkRule{URLSetting: "url", StripStaleFields: true}
	case "instagram":
		return NativeLinkRule{StripStaleFields: true}
	case "bluesky":
		return NativeLinkRule{URLSetting: "link_url"}
	case "lemmy", "piefed":
		return NativeLinkRule{URLSetting: "url"}
	default:
		return NativeLinkRule{}
	}
}
