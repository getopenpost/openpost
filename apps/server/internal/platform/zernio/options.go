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
	content, settings := req.Content, req.Settings
	var title string
	leg := map[string]any{"platform": remoteNetwork(p.network), "accountId": p.destination}
	switch p.network {
	case "slack":
		content = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(content)
		leg["platformOptions"] = map[string]bool{"unfurlLinks": false, "unfurlMedia": false}
	case "instagram":
		if req.Profile == models.ContentProfileStory || req.OutputProfile == "instagram.story" {
			leg["platformOptions"] = map[string]string{"contentType": "story"}
		}
	case "facebook":
		switch {
		case req.Profile == models.ContentProfileStory || req.OutputProfile == "facebook.story":
			leg["platformOptions"] = map[string]string{"contentType": "story"}
		case req.Profile == models.ContentProfileShortVideo || req.OutputProfile == "facebook.reel":
			leg["platformOptions"] = map[string]string{"contentType": "reel"}
		}
	case "linkedin":
		if docTitle := settingx.String(settings, "document_title"); docTitle != "" {
			leg["platformOptions"] = map[string]string{"documentTitle": docTitle}
		}
	case "snapchat":
		kind := "saved_story"
		if req.Profile == models.ContentProfileShortVideo || req.OutputProfile == "snapchat.spotlight" {
			kind = "spotlight"
		}
		leg["platformOptions"] = map[string]string{"contentType": kind}
	case "pinterest":
		options := map[string]any{"boardId": settingx.String(settings, "board_id"), "isAiGenerated": settingx.Bool(settings, "is_ai_generated")}
		if pinTitle := settingx.String(settings, "pin_title"); pinTitle != "" {
			options["title"] = pinTitle
		}
		if link := settingx.String(settings, "destination_link"); link != "" {
			options["link"] = link
		}
		leg["platformOptions"] = options
	case "youtube":
		content = textutil.FirstNonEmptyRaw(req.Description, settingx.String(settings, "description"), req.Content)
		leg["platformOptions"] = map[string]any{
			"title": textutil.FirstNonEmpty(settingx.String(settings, "title"), req.Title), "visibility": settingx.String(settings, "privacy"),
			"madeForKids":            settingx.Bool(settings, "self_declared_made_for_kids"),
			"containsSyntheticMedia": settingx.Bool(settings, "contains_synthetic_media"),
			"notifySubscribers":      settingx.BoolDefault(settings, "notify_subscribers", true),
		}
	case "tiktok":
		options, photoTitle, err := p.tiktokOptions(ctx, req, media)
		if err != nil {
			return nil, err
		}
		title = photoTitle
		leg["platformOptions"] = options
	case "telegram":
		// Zernio defaults to Telegram HTML mode. Preserve authored plain text.
		content = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(content)
	case "discord":
		// v2 has no allowed_mentions equivalent. Keep text from pinging a
		// channel, role or user via a connection with broader permissions.
		content = discordMentions.ReplaceAllString(content, "@\u200b$1")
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
		return nil, "", err
	}
	if limits.Platform != "tiktok" || !limits.CanPostMore {
		return nil, "", errors.New("this TikTok account cannot publish right now")
	}
	if !isPhoto {
		durationMS := media[0].DurationMS
		if durationMS <= 0 || durationMS > limits.PostingLimits.MaxVideoDurationSec*1000 {
			return nil, "", errors.New("this TikTok account cannot publish the selected video right now")
		}
	}
	allowed := false
	for _, option := range limits.PrivacyLevels {
		if option.Value == privacy {
			allowed = true
			break
		}
	}
	if !allowed {
		return nil, "", errors.New("the selected audience is unavailable for this TikTok account")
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
		if settingx.String(settings, "cover_index") != "" {
			coverIndex := settingx.Int(settings, "cover_index")
			if coverIndex < 0 || coverIndex >= len(media) {
				return nil, "", errUnsupported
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
		return options, photoTitle, nil
	}
	options["allowDuet"] = settingx.Bool(settings, "duet")
	options["allowStitch"] = settingx.Bool(settings, "stitch")
	options["videoMadeWithAi"] = settingx.Bool(settings, "is_aigc")
	return options, "", nil
}
