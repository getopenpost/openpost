package publisher

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"io/fs"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/deliveryfailure"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/stretchr/testify/require"
)

type fakePublisherStorage struct {
	opened  []string
	openErr error
	body    string
}

func (f *fakePublisherStorage) Driver() string { return "s3" }
func (f *fakePublisherStorage) Save(context.Context, string, io.Reader) (string, error) {
	return "", nil
}
func (f *fakePublisherStorage) Delete(context.Context, string) error { return nil }
func (f *fakePublisherStorage) GetURL(string) string                 { return "" }
func (f *fakePublisherStorage) Open(_ context.Context, id string) (io.ReadCloser, error) {
	f.opened = append(f.opened, id)
	if f.openErr != nil {
		return nil, f.openErr
	}
	return io.NopCloser(strings.NewReader(f.body)), nil
}

type fakePublisherAdapter struct {
	publishCalls int
	publishErr   error
	externalID   string
	lastRequest  *platform.PublishRequest
}

func (f *fakePublisherAdapter) GenerateAuthURL(string) (string, map[string]string) {
	return "", nil
}
func (f *fakePublisherAdapter) ExchangeCode(context.Context, string, map[string]string) (*platform.TokenResult, error) {
	return nil, nil
}
func (f *fakePublisherAdapter) RefreshCapability() platform.RefreshCapability {
	return platform.RefreshCapability{}
}
func (f *fakePublisherAdapter) RefreshToken(context.Context, platform.RefreshTokenInput) (*platform.TokenResult, error) {
	return nil, nil
}
func (f *fakePublisherAdapter) GetProfile(context.Context, string) (*platform.UserProfile, error) {
	return nil, nil
}
func (f *fakePublisherAdapter) UploadMedia(_ context.Context, _, _, _ string, reader io.Reader) (string, error) {
	if _, err := io.Copy(io.Discard, reader); err != nil {
		return "", err
	}
	return "platform-media-id", nil
}
func (f *fakePublisherAdapter) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	f.publishCalls++
	if err := req.BeginWrite(platform.PublishResult{ProviderState: "fake_publish", RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	f.lastRequest = req
	if f.publishErr != nil {
		return platform.PublishResult{}, f.publishErr
	}
	id := f.externalID
	if id == "" {
		id = "external-post-id"
	}
	result := platform.AcceptedPublishResult(id)
	return result, req.Checkpoint(result)
}

type capturingDirectPublisher struct {
	platform.Publisher
	media []platform.UploadMediaRequest
}

func (c *capturingDirectPublisher) PublishWithMedia(_ context.Context, _, _ string, _ *platform.PublishRequest, media []platform.UploadMediaRequest) (platform.PublishResult, error) {
	c.media = media
	return platform.PublishResult{}, nil
}

func TestPublishProviderPassesVideoSizeToDirectMediaPublisher(t *testing.T) {
	t.Parallel()
	provider := &capturingDirectPublisher{}
	service := &Service{storage: &fakePublisherStorage{body: "fixture-video"}}

	_, err := service.publishProvider(t.Context(), provider, "token", "account", &platform.PublishRequest{}, []models.MediaAttachment{{
		FilePath: "media/video.mp4", OriginalFilename: "video.mp4", MimeType: "video/mp4", Size: 13,
		Width: 1080, Height: 1920, DurationMS: 46863,
	}})

	require.NoError(t, err)
	require.Len(t, provider.media, 1)
	require.Equal(t, 1080, provider.media[0].Width)
	require.Equal(t, 1920, provider.media[0].Height)
	require.Equal(t, int64(46863), provider.media[0].DurationMS)
}

type readingDirectPublisher struct{ platform.Publisher }

func (readingDirectPublisher) PublishWithMedia(_ context.Context, _, _ string, _ *platform.PublishRequest, media []platform.UploadMediaRequest) (platform.PublishResult, error) {
	if _, err := io.ReadAll(media[0].Reader); err != nil {
		return platform.PublishResult{}, fmt.Errorf("upload media: %w", err)
	}
	return platform.AcceptedPublishResult("external-post-id"), nil
}

func TestPublishingRefusesAFileThatChangedAfterItsUpload(t *testing.T) {
	t.Parallel()
	digest := sha256.Sum256([]byte("reviewed"))
	media := models.MediaAttachment{
		FilePath: mediastore.NewSealedKey("clip.mp4").String(), OriginalFilename: "clip.mp4", MimeType: "video/mp4",
		Size: 8, FileHash: hex.EncodeToString(digest[:]),
	}
	publish := func(stored string) error {
		service := &Service{storage: &fakePublisherStorage{body: stored}}
		_, err := service.publishProvider(t.Context(), readingDirectPublisher{}, "token", "account", &platform.PublishRequest{}, []models.MediaAttachment{media})
		return err
	}
	require.NoError(t, publish("reviewed"))
	err := publish("replaced")
	require.ErrorIs(t, err, mediastore.ErrObjectChanged)
	failure := deliveryfailure.Classify(err)
	require.Equal(t, "media_file_changed", failure.Code)
	require.False(t, failure.Retryable)
}

func TestDirectUploadReportsMissingVideo(t *testing.T) {
	provider := &capturingDirectPublisher{}
	service := &Service{storage: &fakePublisherStorage{openErr: fs.ErrNotExist}}
	_, err := service.publishProvider(t.Context(), provider, "token", "account", &platform.PublishRequest{}, []models.MediaAttachment{{FilePath: "clip.mp4", MimeType: "video/mp4"}})
	require.Error(t, err)
	require.Equal(t, "media_file_missing", deliveryfailure.Classify(err).Code)
	require.Empty(t, provider.media)
}
