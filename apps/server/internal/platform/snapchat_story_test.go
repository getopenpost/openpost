package platform_test

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

const (
	snapProfile = "ce641d8e-6cb7-4487-b07f-520bbd1783ae"
	snapPath    = "/v1/public_profiles/" + snapProfile
	snapMedia   = "fd393fed-7807-4974-8463-67a6694a7c40"
	snapUpload  = "/us" + snapPath + "/media/" + snapMedia + "/multipart-upload"
	snapReceipt = "46ee431a-e57d-4183-8834-780208978bb9"
)

type snapFixture struct {
	t        *testing.T
	jpeg     []byte
	key, iv  []byte
	calls    []string
	scenario string
}

func (f *snapFixture) RoundTrip(r *http.Request) (*http.Response, error) {
	t := f.t
	require.Equal(t, "POST", r.Method)
	require.Equal(t, "https://businessapi.snapchat.com"+r.URL.Path, r.URL.String())
	require.Equal(t, "Bearer fixture", r.Header.Get("Authorization"))
	require.Empty(t, r.Header.Get("Idempotency-Key"))
	reply := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	}
	switch r.URL.Path {
	case snapPath + "/media":
		f.calls = append(f.calls, "create")
		require.Equal(t, "application/json", r.Header.Get("Content-Type"))
		var payload struct {
			Type, Name string
			Key, IV    []byte
		}
		require.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
		require.Equal(t, "IMAGE", payload.Type)
		require.Equal(t, "story.jpg", payload.Name)
		require.Len(t, payload.Key, 32)
		require.Len(t, payload.IV, 16)
		f.key, f.iv = payload.Key, payload.IV
		finalize := snapUpload
		if f.scenario == "foreign path" {
			finalize = "//elsewhere.example" + snapUpload
		}
		return reply(200, fmt.Sprintf(`{"request_status":"SUCCESS","media_id":%q,"add_path":%q,"finalize_path":%q}`, snapMedia, snapUpload, finalize))
	case snapUpload:
		require.NoError(t, r.ParseMultipartForm(1<<20))
		action := r.FormValue("action")
		f.calls = append(f.calls, action)
		if action == "ADD" {
			require.Equal(t, "1", r.FormValue("part_number"))
			file, _, err := r.FormFile("file")
			require.NoError(t, err)
			defer file.Close()
			encrypted, err := io.ReadAll(file)
			require.NoError(t, err)
			block, err := aes.NewCipher(f.key)
			require.NoError(t, err)
			cipher.NewCBCDecrypter(block, f.iv).CryptBlocks(encrypted, encrypted)
			pad := 16 - len(f.jpeg)%16
			require.Equal(t, append(bytes.Clone(f.jpeg), bytes.Repeat([]byte{byte(pad)}, pad)...), encrypted)
		} else {
			require.Equal(t, "FINALIZE", action)
			require.Empty(t, r.MultipartForm.File)
			require.Empty(t, r.FormValue("part_number"))
			if f.scenario == "failed finalize" {
				return reply(200, `{"request_status":"ERROR"}`)
			}
		}
		return reply(200, `{"request_status":"SUCCESS"}`)
	case snapPath + "/stories":
		f.calls = append(f.calls, "story")
		require.Equal(t, "application/json", r.Header.Get("Content-Type"))
		data, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, `{"media_id":"fd393fed-7807-4974-8463-67a6694a7c40"}`, string(data))
		switch f.scenario {
		case "timeout":
			return nil, context.DeadlineExceeded
		case "already posting":
			return reply(400, `{"request_status":"ERROR","error_code":"MEDIA_POSTING_ALREADY_IN_PROGRESS"}`)
		case "server error":
			return reply(503, `{"request_status":"ERROR"}`)
		case "missing receipt":
			return reply(200, `{"request_status":"SUCCESS"}`)
		default:
			return reply(200, `{"request_status":"SUCCESS","request_id":"46ee431a-e57d-4183-8834-780208978bb9"}`)
		}
	}
	t.Fatalf("unexpected Snap path %s", r.URL.Path)
	return nil, nil
}

func newSnapFixture(t *testing.T, scenario string) (platform.DirectMediaPublisher, *snapFixture) {
	t.Helper()
	var b bytes.Buffer
	require.NoError(t, jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 90, 160)), nil))
	fixture := &snapFixture{t: t, scenario: scenario, jpeg: b.Bytes()}
	platform.ReplaceHTTPClientForTest(t, &http.Client{Transport: fixture})
	adapters, _, err := platform.BuildAdapterRegistry([]platform.AppConfig{{Provider: "snapchat", ClientID: "client", ClientSecret: "fixture", RedirectURI: "https://post.example/api/v1/accounts/snapchat/callback", SnapchatPublicProfileApproved: true}}, platform.RegistryOptions{})
	require.NoError(t, err)
	return adapters["snapchat"].(platform.DirectMediaPublisher), fixture
}

func (f *snapFixture) media() []platform.UploadMediaRequest {
	return []platform.UploadMediaRequest{{Reader: bytes.NewReader(f.jpeg), MimeType: "image/jpeg", Size: int64(len(f.jpeg))}}
}

func TestSnapchatStoryDurableSubmission(t *testing.T) {
	for _, scenario := range []string{"success", "timeout", "already posting", "server error", "missing receipt"} {
		t.Run(scenario, func(t *testing.T) {
			adapter, fixture := newSnapFixture(t, scenario)
			db := testdb.New(t)
			fingerprint, err := providerwrite.Fingerprint("story", map[string]string{"image": "1"})
			require.NoError(t, err)
			input := providerwrite.Input{OperationID: "story-op", AuthorizationID: "authorization", WorkspaceID: "workspace", PublicationID: "publication", RenditionID: "rendition", SocialAccountID: "account", TargetKey: "snapchat:account", Provider: "snapchat", Operation: "publish", PayloadFingerprint: fingerprint}
			seedMetaWriteParents(t, db, input)
			send := func(ctx context.Context, c *providerwrite.Control) (platform.PublishResult, error) {
				req := &platform.PublishRequest{WorkspaceID: "workspace", Profile: "story", OutputProfile: "snapchat.story"}
				c.BindPublishRequest(req)
				return adapter.PublishWithMedia(ctx, "fixture", snapProfile, req, fixture.media())
			}
			for range 2 {
				result, err := providerwrite.New(db).Execute(t.Context(), input, send, nil)
				if scenario == "success" {
					require.NoError(t, err)
					require.Equal(t, "request:"+snapReceipt, result.ExternalID)
					require.Equal(t, snapReceipt, result.ProviderReference)
					require.Empty(t, result.ExternalURL)
					require.Equal(t, platform.PublishRetryNever, result.RetrySafety)
				} else {
					require.True(t, providerwrite.IsAmbiguous(err), "%v", err)
				}
			}
			require.Equal(t, []string{"create", "ADD", "FINALIZE", "story"}, fixture.calls)
		})
	}
}

func TestSnapchatStoryRejectsInvalidMediaBeforePublishing(t *testing.T) {
	for _, scenario := range []string{"invalid", "oversized", "wrong aspect", "text", "wrong profile", "foreign path", "failed finalize"} {
		t.Run(scenario, func(t *testing.T) {
			adapter, fixture := newSnapFixture(t, scenario)
			if scenario == "wrong aspect" {
				var b bytes.Buffer
				require.NoError(t, jpeg.Encode(&b, image.NewGray(image.Rect(0, 0, 89, 160)), nil))
				fixture.jpeg = b.Bytes()
			}
			media := fixture.media()
			req := &platform.PublishRequest{WorkspaceID: "workspace", Profile: "story"}
			req.SetWriteFence(func(platform.PublishResult) error { t.Fatal("unexpected Story write"); return nil }, nil)
			var expected []string
			switch scenario {
			case "invalid":
				media[0].Reader = bytes.NewReader(make([]byte, len(fixture.jpeg)))
			case "oversized":
				media[0].Size = 8<<20 + 1
			case "text":
				req.Content = "caption"
			case "wrong profile":
				req.Profile = "image_post"
			case "foreign path":
				expected = []string{"create"}
			case "failed finalize":
				expected = []string{"create", "ADD", "FINALIZE"}
			}
			_, err := adapter.PublishWithMedia(t.Context(), "fixture", snapProfile, req, media)
			require.Error(t, err)
			require.Equal(t, expected, fixture.calls)
		})
	}
}
