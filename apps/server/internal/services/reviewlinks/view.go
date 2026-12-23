package reviewlinks

import (
	"context"
	"encoding/json"
	"net/url"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediasigner"
	"github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

// titledNetworks print a post's title. Elsewhere the title only names the post
// inside OpenPost, so a client who holds a link is not shown it.
var titledNetworks = map[string]bool{"youtube": true, "peertube": true, "pinterest": true, "lemmy": true, "piefed": true, "reddit": true}

// PublicSnapshot copies out of a submitted version only what the client needs
// to judge it: the words, the media, the destination and the time. It starts
// from nothing, so a field added to the stored version stays private until
// someone adds it here.
func PublicSnapshot(snapshotJSON string) (publications.PublicationResponse, error) {
	var stored publications.PublicationResponse
	if err := json.Unmarshal([]byte(snapshotJSON), &stored); err != nil {
		return publications.PublicationResponse{}, err
	}
	public := publications.PublicationResponse{ID: stored.ID, ScheduledAt: stored.ScheduledAt, Metadata: map[string]any{}, Renditions: []publications.RenditionResponse{}, Segments: []publications.PublicationSegmentResponse{}, Media: []publications.MediaSummary{}}
	for _, rendition := range stored.Renditions {
		title := ""
		if titledNetworks[strings.ToLower(rendition.Platform)] {
			title = textutil.FirstNonEmpty(rendition.Title, stored.Title)
		}
		allowed := publicSettingKeys(rendition.Platform, rendition.OutputProfile)
		shown := publications.RenditionResponse{
			ID: rendition.ID, Account: rendition.Account, Platform: rendition.Platform, Profile: rendition.Profile, OutputProfile: rendition.OutputProfile,
			ScheduleOverride: rendition.ScheduleOverride, Body: rendition.Body, Title: title, Description: rendition.Description,
			Settings: publicSettings(rendition.Settings, allowed), Segments: []publications.RenditionSegmentResponse{}, Media: publicMedia(rendition.Media, allowed),
		}
		for _, segment := range rendition.Segments {
			segmentTitle := ""
			if title != "" {
				segmentTitle = segment.Title
			}
			shown.Segments = append(shown.Segments, publications.RenditionSegmentResponse{
				ID: segment.ID, Position: segment.Position, Body: segment.Body, Title: segmentTitle, Description: segment.Description, URL: segment.URL,
				Settings: publicSettings(segment.Settings, allowed), Media: publicMedia(segment.Media, allowed), OutputMedia: publicMedia(segment.OutputMedia, allowed),
			})
		}
		public.Renditions = append(public.Renditions, shown)
	}
	return public, nil
}

// coverKeys name the files a version uses as its cover.
var coverKeys = []string{"cover_media_id", "thumbnail_media_id"}

// publicSettingKeys are the choices the network acts on. Anything else stored
// with them, such as who a mention points to, is the team's own record.
func publicSettingKeys(platform, outputProfile string) map[string]bool {
	keys := map[string]bool{"first_comment": true}
	for _, key := range coverKeys {
		keys[key] = true
	}
	if capability, found := capabilities.FindOutput(platform, outputProfile); found {
		for _, setting := range capability.Settings {
			keys[setting.Key] = true
		}
	}
	return keys
}

func publicSettings(settings map[string]any, allowed map[string]bool) map[string]any {
	shown := map[string]any{}
	for key, value := range settings {
		if allowed[key] {
			shown[key] = value
		}
	}
	return shown
}

func publicMedia(items []publications.MediaSummary, allowed map[string]bool) []publications.MediaSummary {
	shown := make([]publications.MediaSummary, 0, len(items))
	for _, item := range items {
		shown = append(shown, publications.MediaSummary{ID: item.ID, MimeType: item.MimeType, Width: item.Width, Height: item.Height, DurationMS: item.DurationMS, AspectRatio: item.AspectRatio, Role: item.Role, DisplayOrder: item.DisplayOrder, AltText: item.AltText, Settings: publicSettings(item.Settings, allowed)})
	}
	return shown
}

// snapshotMediaIDs lists every file a public snapshot shows, covers included.
func snapshotMediaIDs(post publications.PublicationResponse) []string {
	ids := []string{}
	add := func(items []publications.MediaSummary) {
		for _, item := range items {
			ids = append(ids, item.ID)
			ids = append(ids, coverIDs(item.Settings)...)
		}
	}
	for _, rendition := range post.Renditions {
		ids = append(ids, coverIDs(rendition.Settings)...)
		add(rendition.Media)
		for _, segment := range rendition.Segments {
			ids = append(ids, coverIDs(segment.Settings)...)
			add(segment.Media)
			add(segment.OutputMedia)
		}
	}
	return ids
}

func coverIDs(settings map[string]any) []string {
	ids := []string{}
	for _, key := range coverKeys {
		if id, _ := settings[key].(string); id != "" && !strings.Contains(id, "/") {
			ids = append(ids, id)
		}
	}
	return ids
}

// ReviewLinkOutputSettings names the provider options a version may carry, so the page
// can label them without reading the signed-in catalogue.
type ReviewLinkOutputSettings struct {
	Platform      string                           `json:"platform"`
	OutputProfile string                           `json:"output_profile"`
	Settings      []capabilities.SettingDefinition `json:"settings" nullable:"false"`
}

func outputSettings(post publications.PublicationResponse) []ReviewLinkOutputSettings {
	out := []ReviewLinkOutputSettings{}
	for _, rendition := range post.Renditions {
		capability, found := capabilities.FindOutput(rendition.Platform, rendition.OutputProfile)
		if found {
			out = append(out, ReviewLinkOutputSettings{Platform: rendition.Platform, OutputProfile: rendition.OutputProfile, Settings: append([]capabilities.SettingDefinition{}, capability.Settings...)})
		}
	}
	return out
}

// ReviewLinkItem is one post on the client's page.
type ReviewLinkItem struct {
	PostID   string                            `json:"post_id"`
	ReviewID string                            `json:"review_id"`
	Epoch    int                               `json:"epoch"`
	State    string                            `json:"state" enum:"pending,approved,changes_requested,updating"`
	Resent   bool                              `json:"resent" doc:"An earlier version of this post was sent through the same link"`
	Note     string                            `json:"note,omitempty"`
	Feedback string                            `json:"feedback,omitempty"`
	Post     *publications.PublicationResponse `json:"post,omitempty" doc:"The submitted version. Omitted while the author is changing the post."`
	Outputs  []ReviewLinkOutputSettings        `json:"outputs,omitempty"`
	Media    map[string]string                 `json:"media,omitempty" doc:"Address of each file in this version, valid only while the link is"`
}

func (l Link) Items(ctx context.Context, db bun.IDB, signer *mediasigner.Signer) ([]ReviewLinkItem, error) {
	reviews, err := l.Reviews(ctx, db)
	if err != nil {
		return nil, err
	}
	items := make([]ReviewLinkItem, 0, len(reviews))
	for _, review := range reviews {
		item := ReviewLinkItem{PostID: review.PublicationID, ReviewID: review.ID, Epoch: review.Epoch, State: review.State(), Resent: review.Versions > 1}
		if item.State != StateUpdating {
			post, err := PublicSnapshot(review.SnapshotJSON)
			if err != nil {
				return nil, err
			}
			item.Post, item.Outputs = &post, outputSettings(post)
			item.Note, item.Feedback = review.Note, review.Feedback
			item.Media = map[string]string{}
			for _, id := range snapshotMediaIDs(post) {
				item.Media[id] = l.MediaURL(signer, id)
			}
		}
		items = append(items, item)
	}
	return items, nil
}

// mediaSubject keeps a link's media signatures apart from every other media
// signature, and from those of any other link.
func mediaSubject(linkID, mediaID string) string { return "review-link:" + linkID + ":" + mediaID }

// MediaURL addresses one file through the link. The address is not the link's
// secret, and MediaVisible checks the link again on every read.
func (l Link) MediaURL(signer *mediasigner.Signer, mediaID string) string {
	query := url.Values{"exp": {strconv.FormatInt(l.ExpiresAt.Unix(), 10)}, "sig": {signer.Sign(mediaSubject(l.ID, mediaID), l.ExpiresAt)}}
	return "/api/v1/review-links/" + url.PathEscape(l.ID) + "/media/" + url.PathEscape(mediaID) + "?" + query.Encode()
}

// MediaVisible reports whether this address may read the file now: it was
// signed for this link, the link still works, and the file is in a version the
// link shows.
func MediaVisible(ctx context.Context, db bun.IDB, signer *mediasigner.Signer, linkID string, media *models.MediaAttachment, signature string, expires int64) (bool, error) {
	if !signer.Verify(mediaSubject(linkID, media.ID), signature, expires) {
		return false, nil
	}
	var link Link
	exists, err := db.NewSelect().Model((*Link)(nil)).Where("id = ? AND workspace_id = ?", linkID, media.WorkspaceID).Exists(ctx)
	if err != nil || !exists {
		return false, err
	}
	if err := db.NewSelect().Model(&link).Where("id = ?", linkID).Scan(ctx); err != nil {
		return false, err
	}
	if status, err := link.Status(ctx, db); err != nil || status != StatusOpen {
		return false, err
	}
	avatar, err := link.isWorkspaceAvatar(ctx, db, media.ID)
	if err != nil || avatar {
		return avatar, err
	}
	reviews, err := link.Reviews(ctx, db)
	if err != nil {
		return false, err
	}
	for _, review := range reviews {
		if review.State() == StateUpdating {
			continue
		}
		post, err := PublicSnapshot(review.SnapshotJSON)
		if err != nil {
			return false, err
		}
		for _, id := range snapshotMediaIDs(post) {
			if id == media.ID {
				return true, nil
			}
		}
	}
	return false, nil
}

func (l Link) isWorkspaceAvatar(ctx context.Context, db bun.IDB, mediaID string) (bool, error) {
	return db.NewSelect().Model((*models.Workspace)(nil)).Where("id = ? AND avatar_url = ?", l.WorkspaceID, "/media/"+mediaID).Exists(ctx)
}

// ReviewLinkWorkspace is how the client's page names who is asking.
type ReviewLinkWorkspace struct {
	Name      string `json:"name"`
	AvatarURL string `json:"avatar_url,omitempty"`
	Color     string `json:"color"`
}

func (l Link) Workspace(ctx context.Context, db bun.IDB, signer *mediasigner.Signer) (ReviewLinkWorkspace, error) {
	var workspace models.Workspace
	if err := db.NewSelect().Model(&workspace).Column("name", "avatar_url", "color").Where("id = ?", l.WorkspaceID).Scan(ctx); err != nil {
		return ReviewLinkWorkspace{}, err
	}
	avatar := strings.TrimSpace(workspace.AvatarURL)
	switch id, local := strings.CutPrefix(avatar, "/media/"); {
	case local && id != "" && !strings.Contains(id, "/"):
		avatar = l.MediaURL(signer, id)
	case !strings.HasPrefix(avatar, "https://"):
		avatar = ""
	}
	return ReviewLinkWorkspace{Name: workspace.Name, AvatarURL: avatar, Color: workspace.Color}, nil
}
