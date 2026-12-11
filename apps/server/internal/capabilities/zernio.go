package capabilities

import (
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/providerlimits"
)

// ZernioInstagram keeps the shared Instagram output identity and caption rules.
// The worker uploads media itself, so the origin can remain private.
func ZernioInstagram() Capability {
	feed, _ := Find(ProviderInstagram, models.ContentProfileImagePost)
	feed.RequiresPublicMedia = false
	feed.Media.RequiresPublicURL = false
	feed.Media.RequiresHTTPSFetchable = false
	feed.Media.MaxSizeBytes = providerlimits.ZernioInstagramImageMaxBytes
	feed.Media.AllowedMIMEs = []string{"image/jpeg", "image/png"}
	fields := feed.Settings
	feed.Settings = nil
	for _, field := range fields {
		if field.Key == "alt_text" {
			feed.Settings = append(feed.Settings, field)
		}
	}
	feed.Notices = nil
	feed.Caveats = nil
	return feed
}

// ResolveZernio uses the same restricted catalog at compose time and on save.
func ResolveZernio(provider string, input ResolveInput) ResolvedCapability {
	feed := ZernioInstagram()
	resolved := ResolveCatalog(provider, []Capability{feed}, input)
	if provider != feed.Provider || (input.RequestedOutputProfile != "" && input.RequestedOutputProfile != feed.OutputProfile) {
		resolved.Compatible = false
		resolved.Issues = append(resolved.Issues, unsupportedZernioFormat())
	}
	resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(input.Settings)...)
	for _, segment := range input.Segments {
		resolved.Issues = append(resolved.Issues, ZernioSettingsIssues(segment.Settings)...)
	}
	resolved.Compatible = resolved.Compatible && !hasErrorIssues(resolved.Issues)
	return resolved
}

func unsupportedZernioFormat() ValidationIssue {
	return validationIssue("unsupported_destination", "Zernio supports one Instagram feed image.", ProviderInstagram, models.ContentProfileImagePost, "output_profile")
}

func ValidateZernioSegment(rendition models.Rendition, count int, body, title, description string, media []MediaItem, settings map[string]any) []ValidationIssue {
	feed := ZernioInstagram()
	if count != 1 || rendition.Platform != feed.Provider || rendition.OutputProfile != feed.OutputProfile || rendition.Profile != feed.Profile {
		return []ValidationIssue{unsupportedZernioFormat()}
	}
	issues := validateCapability(feed, body, title, description, media, settings)
	return append(issues, ZernioSettingsIssues(settings)...)
}

// These settings are meaningful for native Instagram. Reject them before
// admission even when a client reuses settings saved for another connection.
func ZernioSettingsIssues(settings map[string]any) []ValidationIssue {
	if len(settings) == 0 {
		return nil
	}
	var issues []ValidationIssue
	if mode, ok := settings["text_card"].(string); ok && mode != "" && mode != "off" {
		issues = append(issues, validationIssue("unsupported_setting", "Add an image for Zernio instead of a text card.", ProviderInstagram, models.ContentProfileImagePost, "text_card"))
	}
	for _, field := range instagramSettings(models.ContentProfileImagePost) {
		if value, ok := settings[field.Key]; ok && value != nil {
			issues = append(issues, settingValidationIssue(ZernioInstagram(), field, "unsupported_setting", "This setting requires a direct Instagram connection."))
		}
	}
	return issues
}
