package platform

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/openpost/backend/internal/providerlimits"
	"github.com/openpost/backend/internal/textutil"
)

// videos.update replaces the entire part. Merge against the current video and
// avoid another write when an earlier update succeeded but its response was lost.
func applyYouTubeLocalizations(ctx context.Context, token, id string, req UploadMediaRequest, desired map[string]providerlimits.YouTubeLocalization) error {
	endpoint := youtubeAPIBaseURL + "/videos?part=localizations"
	headers := bearerHeaders(token)
	response, err := doYouTubeRequest(ctx, http.MethodGet, endpoint+"&id="+url.QueryEscape(id), nil, headers)
	if err != nil {
		return fmt.Errorf("reading youtube translations: %w", err)
	}
	if err = youtubeAPIError(response); err != nil {
		return err
	}
	type video struct {
		ID            string                                        `json:"id"`
		Localizations map[string]providerlimits.YouTubeLocalization `json:"localizations"`
	}
	var result struct {
		Items []video `json:"items"`
	}
	if err = json.Unmarshal(response.body, &result); err != nil {
		return fmt.Errorf("decoding youtube translations: %w", err)
	}
	if len(result.Items) != 1 || result.Items[0].ID != id {
		return errors.New("youtube video unavailable for translation")
	}
	current := result.Items[0]
	if current.Localizations == nil {
		current.Localizations = map[string]providerlimits.YouTubeLocalization{}
	}
	changed := false
	for code, next := range desired {
		previous := current.Localizations[code]
		if next.Description == "" {
			next.Description = previous.Description
		}
		if previous != next {
			current.Localizations[code] = next
			changed = true
		}
	}
	if !changed {
		return nil
	}
	body, err := json.Marshal(current)
	if err != nil {
		return err
	}
	headers[headerContentType] = contentTypeJSON
	if err = checkUploadWrite(ctx, req); err != nil {
		return err
	}
	response, err = doYouTubeRequest(ctx, http.MethodPut, endpoint, bytes.NewReader(body), headers)
	if err != nil {
		return fmt.Errorf("updating youtube translations: %w", err)
	}
	return youtubeAPIError(response)
}

func validateYouTubeCaptionFiles(req UploadMediaRequest, tracks []providerlimits.YouTubeCaptionTrack) error {
	for _, track := range tracks {
		file := req.CaptionFiles[track.MediaID]
		if file.Open == nil {
			return fmt.Errorf("missing youtube caption file for %s", track.Language)
		}
		if err := validateYouTubeCaptionFile(file.MimeType, file.Size); err != nil {
			return err
		}
	}
	if req.CaptionReader != nil {
		if settingString(req.Settings, "caption_language") == "" {
			return errors.New("youtube caption_language is required when a caption file is attached")
		}
		return validateYouTubeCaptionFile(req.CaptionMimeType, req.CaptionSize)
	}
	if settingString(req.Settings, "caption_media_id") != "" {
		return errors.New("missing youtube caption file")
	}
	return nil
}

func validateYouTubeCaptionFile(mime string, size int64) error {
	switch strings.ToLower(strings.TrimSpace(strings.SplitN(mime, ";", 2)[0])) {
	case "text/vtt", "application/x-subrip", "text/srt", "application/srt":
	default:
		return errors.New("choose a VTT or SRT caption file")
	}
	if size <= 0 || size > providerlimits.YouTubeCaptionMaxBytes {
		return errors.New("choose a nonempty caption file up to 20 MiB")
	}
	return nil
}

func captionIdentity(code, name string) string {
	return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(code), "_", "-")) + "\n" + strings.TrimSpace(name)
}

func (y *YouTubeAdapter) finalizeYouTubeCaption(
	ctx context.Context, token, id string, req UploadMediaRequest, tracks []providerlimits.YouTubeCaptionTrack,
	resuming bool, providerState *youtubeResumableUploadState, state *ResumableMediaUploadState, checkpoint MediaUploadCheckpoint,
) error {
	if providerState.CaptionApplied || (req.CaptionReader == nil && len(tracks) == 0) {
		return nil
	}
	var existing map[string]bool
	if resuming {
		var err error
		existing, err = existingYouTubeCaptions(ctx, token, id)
		if err != nil {
			return err
		}
	}
	if req.CaptionReader != nil {
		code := settingString(req.Settings, "caption_language")
		if !existing[captionIdentity(code, textutil.FirstNonEmpty(req.CaptionFilename, code))] {
			if err := y.addYouTubeCaption(ctx, token, id, req, state); err != nil {
				return err
			}
		}
	}
	for _, track := range tracks {
		if existing[captionIdentity(track.Language, track.Name)] {
			continue
		}
		file := req.CaptionFiles[track.MediaID]
		reader, err := file.Open()
		if err != nil {
			return fmt.Errorf("opening youtube captions for %s: %w", track.Language, err)
		}
		err = y.addYouTubeCaption(ctx, token, id, UploadMediaRequest{
			BeforeWrite: req.BeforeWrite, Settings: map[string]any{"caption_language": track.Language},
			CaptionFilename: track.Name, CaptionMimeType: file.MimeType, CaptionSize: file.Size, CaptionReader: reader,
		}, state)
		_ = reader.Close()
		if err != nil {
			return fmt.Errorf("uploading youtube captions for %s: %w", track.Language, err)
		}
	}
	providerState.CaptionApplied = true
	return checkpointYouTubeProviderState(state, *providerState, checkpoint)
}
