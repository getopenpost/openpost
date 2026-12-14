package zernio

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/settingx"
	"github.com/openpost/backend/internal/textutil"
)

// Only allow-listed v2 options cross the provider boundary. Never relay an
// OpenPost settings map or let it override the account or dispatch time.
func (p *publisher) postBody(ctx context.Context, req *platform.PublishRequest, media []platform.UploadMediaRequest) (map[string]any, error) {
	content, title, options, err := p.platformPayload(ctx, req, media)
	if err != nil {
		return nil, err
	}
	leg := map[string]any{"platform": remoteNetwork(p.network), "accountId": p.destination}
	if options != nil {
		leg["platformOptions"] = options
	}
	body := map[string]any{"publishNow": true, "platforms": []map[string]any{leg}}
	if title != "" {
		body["title"] = title
	}
	if content != "" {
		body["content"] = content
	}
	return body, nil
}

func (p *publisher) platformPayload(ctx context.Context, req *platform.PublishRequest, media []platform.UploadMediaRequest) (content, title string, options any, err error) {
	content = req.Content
	switch p.network {
	case "slack":
		return escapeHTMLText(content), "", map[string]bool{"unfurlLinks": false, "unfurlMedia": false}, nil
	case "instagram":
		return content, "", instagramOptions(req), nil
	case "facebook":
		return content, "", facebookOptions(req), nil
	case "linkedin":
		return content, "", linkedinOptions(req.Settings), nil
	case "snapchat":
		return content, "", snapchatOptions(req), nil
	case "pinterest":
		return content, "", pinterestOptions(req.Settings), nil
	case "youtube":
		content = textutil.FirstNonEmptyRaw(req.Description, settingx.String(req.Settings, "description"), req.Content)
		return content, "", youtubeOptions(req), nil
	case "tiktok":
		opts, photoTitle, err := p.tiktokOptions(ctx, req, media)
		return content, photoTitle, opts, err
	case "telegram":
		// Zernio defaults to Telegram HTML mode. Preserve authored plain text.
		return escapeHTMLText(content), "", nil, nil
	case "discord":
		// v2 has no allowed_mentions equivalent. Keep text from pinging a
		// channel, role or user via a connection with broader permissions.
		return discordMentions.ReplaceAllString(content, "@\u200b$1"), "", nil, nil
	default:
		return content, "", nil, nil
	}
}

func escapeHTMLText(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

func instagramOptions(req *platform.PublishRequest) any {
	if req.Profile == models.ContentProfileStory || req.OutputProfile == "instagram.story" {
		return map[string]string{"contentType": "story"}
	}
	return nil
}

func facebookOptions(req *platform.PublishRequest) any {
	switch {
	case req.Profile == models.ContentProfileStory || req.OutputProfile == "facebook.story":
		return map[string]string{"contentType": "story"}
	case req.Profile == models.ContentProfileShortVideo || req.OutputProfile == "facebook.reel":
		return map[string]string{"contentType": "reel"}
	default:
		return nil
	}
}

func linkedinOptions(settings map[string]any) any {
	if docTitle := settingx.String(settings, "document_title"); docTitle != "" {
		return map[string]string{"documentTitle": docTitle}
	}
	return nil
}

func snapchatOptions(req *platform.PublishRequest) any {
	kind := "saved_story"
	if req.Profile == models.ContentProfileShortVideo || req.OutputProfile == "snapchat.spotlight" {
		kind = "spotlight"
	}
	return map[string]string{"contentType": kind}
}

func pinterestOptions(settings map[string]any) map[string]any {
	options := map[string]any{
		"boardId":       settingx.String(settings, "board_id"),
		"isAiGenerated": settingx.Bool(settings, "is_ai_generated"),
	}
	if pinTitle := settingx.String(settings, "pin_title"); pinTitle != "" {
		options["title"] = pinTitle
	}
	if link := settingx.String(settings, "destination_link"); link != "" {
		options["link"] = link
	}
	return options
}

func youtubeOptions(req *platform.PublishRequest) map[string]any {
	settings := req.Settings
	return map[string]any{
		"title":                  textutil.FirstNonEmpty(settingx.String(settings, "title"), req.Title),
		"visibility":             settingx.String(settings, "privacy"),
		"madeForKids":            settingx.Bool(settings, "self_declared_made_for_kids"),
		"containsSyntheticMedia": settingx.Bool(settings, "contains_synthetic_media"),
		"notifySubscribers":      settingx.BoolDefault(settings, "notify_subscribers", true),
	}
}

var discordMentions = regexp.MustCompile(`@([!&]?[0-9]+>|everyone|here)`)

func (p *publisher) tiktokOptions(ctx context.Context, req *platform.PublishRequest, media []platform.UploadMediaRequest) (map[string]any, string, error) {
	settings := req.Settings
	privacy := settingx.String(settings, "privacy_level")
	isPhoto := req.Profile == models.ContentProfileCarousel || req.OutputProfile == "tiktok.photo"
	if settings["express_consent_given"] != true || settings["content_preview_confirmed"] != true {
		return nil, "", errors.New("review the post and confirm permission to publish to TikTok")
	}
	if len(media) == 0 {
		return nil, "", errUnsupported
	}
	if err := p.checkTikTokLimits(ctx, privacy, isPhoto, media[0].DurationMS); err != nil {
		return nil, "", err
	}
	options := map[string]any{
		"privacyLevel":            privacy,
		"contentPreviewConfirmed": true,
		"expressConsentGiven":     true,
		"allowComment":            settingx.Bool(settings, "comment"),
		"brandPartnerPromote":     settingx.Bool(settings, "brand_content_toggle"),
		"isBrandOrganicPost":      settingx.Bool(settings, "brand_organic_toggle"),
	}
	if isPhoto {
		photoTitle, err := applyTikTokPhotoOptions(options, req, len(media))
		if err != nil {
			return nil, "", err
		}
		return options, photoTitle, nil
	}
	options["allowDuet"] = settingx.Bool(settings, "duet")
	options["allowStitch"] = settingx.Bool(settings, "stitch")
	options["videoMadeWithAi"] = settingx.Bool(settings, "is_aigc")
	return options, "", nil
}

func (p *publisher) checkTikTokLimits(ctx context.Context, privacy string, isPhoto bool, durationMS int64) error {
	mediaType := "video"
	if isPhoto {
		mediaType = "photo"
	}
	var limits struct {
		Platform      string
		CanPostMore   bool
		PrivacyLevels []struct{ Value string }
		PostingLimits struct{ MaxVideoDurationSec int64 }
	}
	if err := p.client.get(ctx, p.key, "/accounts/"+p.destination+"/publishing-limits?mediaType="+mediaType, &limits); err != nil {
		return err
	}
	if limits.Platform != "tiktok" || !limits.CanPostMore {
		return errors.New("this TikTok account cannot publish right now")
	}
	if !isPhoto && (durationMS <= 0 || durationMS > limits.PostingLimits.MaxVideoDurationSec*1000) {
		return errors.New("this TikTok account cannot publish the selected video right now")
	}
	for _, option := range limits.PrivacyLevels {
		if option.Value == privacy {
			return nil
		}
	}
	return errors.New("the selected audience is unavailable for this TikTok account")
}

func applyTikTokPhotoOptions(options map[string]any, req *platform.PublishRequest, mediaCount int) (string, error) {
	settings := req.Settings
	if settingx.String(settings, "cover_index") != "" {
		coverIndex := settingx.Int(settings, "cover_index")
		if coverIndex < 0 || coverIndex >= mediaCount {
			return "", errUnsupported
		}
		options["photoCoverIndex"] = coverIndex
	}
	if autoAddMusic := settingx.BoolPtr(settings, "auto_add_music"); autoAddMusic != nil {
		options["autoAddMusic"] = *autoAddMusic
	}
	photoTitle := settingx.String(settings, "photo_title")
	if photoTitle != "" && req.Content != "" {
		options["description"] = req.Content
	}
	return photoTitle, nil
}
