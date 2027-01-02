package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/inflight"
	"github.com/openpost/backend/internal/netguard"
)

type OpenAIImages struct {
	key, baseURL string
	http         *http.Client
}

func NewOpenAIImages(key string) *OpenAIImages {
	return &OpenAIImages{
		key:     key,
		baseURL: "https://api.openai.com",
		http:    netguard.NewFixedHostClient(4*time.Minute, netguard.WithNoRedirects()),
	}
}

// A paid response has no second download. Give decoding and durable staging
// their own capacity so an unrelated upload cannot turn it away. Wait for
// headers before taking space for the base64 document and decoded image.
const directResponseBytes = (44 << 20) + maxImageBytes

var directResponses = inflight.New(inflight.Limits{
	Total: 2 * directResponseBytes, PerCaller: directResponseBytes, WaitingPerCaller: 16,
})

// The Images API returns the pixels and token counts on the original POST.
// There is no separate download endpoint to poll with the request ID.
type ImageResponse struct {
	release                                              func()
	RequestID                                            string
	Content                                              []byte
	InputTokens, OutputTokens, TotalTokens, CostMicrousd *int64
}

// Release returns the response capacity once the image is staged or discarded.
func (r ImageResponse) Release() {
	if r.release != nil {
		r.release()
	}
}

func OpenAIImageEndpoint(edit bool) string {
	if edit {
		return "/v1/images/edits"
	}
	return "/v1/images/generations"
}

var openAIImageSizes = map[string]string{
	"auto": "auto", "square_hd": "1024x1024",
	"portrait_4_3": "768x1024", "portrait_16_9": "864x1536",
	"landscape_4_3": "1024x768", "landscape_16_9": "1536x864",
}

func openAIImagePayload(input ImageRequest) ([]byte, error) {
	edit := len(input.Source) > 0
	size := openAIImageSizes[input.Size]
	if size == "" || ImageEndpoint(input.Model, edit) == "" || (!edit && len(input.Mask) > 0) {
		return nil, ErrImageRejected
	}
	body := map[string]any{
		"model": input.Model, "prompt": input.Prompt, "quality": input.Quality,
		"size": size, "background": input.Background, "output_format": "png", "n": 1,
	}
	if input.UserID != "" {
		id := sha256.Sum256([]byte("openpost:" + input.UserID))
		body["safety_identifier"] = hex.EncodeToString(id[:])
	}
	if edit {
		body["images"] = []map[string]string{{"image_url": imageDataURI(input.Source)}}
		if len(input.Mask) > 0 {
			body["mask"] = map[string]string{"image_url": imageDataURI(input.Mask)}
		}
	}
	return json.Marshal(body)
}

func (c *OpenAIImages) GenerateImage(ctx context.Context, input ImageRequest) (ImageResponse, error) {
	if input.UserID == "" {
		return ImageResponse{}, inflight.ErrNoCaller
	}
	encoded, err := openAIImagePayload(input)
	if err != nil {
		return ImageResponse{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+OpenAIImageEndpoint(len(input.Source) > 0), bytes.NewReader(encoded))
	if err != nil {
		return ImageResponse{}, err
	}
	req.GetBody = nil // Never replay paid work on a transport interruption.
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Content-Type", "application/json")
	resp, err := paidRequest(req, c.http.Do)
	if err != nil {
		return ImageResponse{}, errors.New("OpenAI image response unavailable")
	}
	defer resp.Body.Close()
	var result ImageResponse
	switch {
	case resp.StatusCode >= 400 && resp.StatusCode < 500 && resp.StatusCode != http.StatusRequestTimeout:
		body, _ := bounded.Prefix(resp.Body, 64<<10)
		err = imageRefusal("OpenAI", resp.StatusCode, body)
	case resp.StatusCode != http.StatusOK:
		err = errors.New("OpenAI image response unavailable")
	default:
		release, waitErr := directResponses.Acquire(ctx, input.UserID, directResponseBytes)
		if waitErr != nil {
			err = waitErr // The image is paid for, so keep its request ID below.
			break
		}
		result, err = decodeOpenAIImage(resp.Body)
		if err != nil {
			release()
		} else {
			result.release = release
		}
	}
	if id := resp.Header.Get("X-Request-ID"); validImageRequestID(id) {
		result.RequestID = id
	}
	return result, err
}

type imageTokenUsage struct {
	Input   *int64 `json:"input_tokens"`
	Output  *int64 `json:"output_tokens"`
	Total   *int64 `json:"total_tokens"`
	Details struct {
		Text  *int64 `json:"text_tokens"`
		Image *int64 `json:"image_tokens"`
	} `json:"input_tokens_details"`
}

func (u imageTokenUsage) apply(result *ImageResponse) {
	if u.Input == nil || u.Output == nil || u.Total == nil || *u.Input < 0 || *u.Output < 0 || *u.Total <= 0 ||
		*u.Total > 1_000_000_000 || *u.Output != *u.Total-*u.Input {
		return
	}
	result.InputTokens, result.OutputTokens, result.TotalTokens = u.Input, u.Output, u.Total
	text, image := u.Details.Text, u.Details.Image
	if text == nil || image == nil || *text < 0 || *text > *u.Input || *image != *u.Input-*text {
		return
	}
	// Both GPT Image 2.5 models have the same direct Images API rates in
	// micro-USD per token. This endpoint has no cached-input discount.
	// https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
	micros := imagePrice(*text, *image, *u.Output)
	result.CostMicrousd = &micros
}

func decodeOpenAIImage(body io.Reader) (ImageResponse, error) {
	var response struct {
		Data []struct {
			Image string `json:"b64_json"`
		} `json:"data"`
		Usage imageTokenUsage `json:"usage"`
	}
	var result ImageResponse
	limit := base64.StdEncoding.EncodedLen(maxImageBytes) + 1<<20
	if json.NewDecoder(io.LimitReader(body, int64(limit))).Decode(&response) != nil {
		return result, errors.New("invalid OpenAI image response")
	}
	response.Usage.apply(&result)
	if len(response.Data) != 1 {
		return result, errors.New("missing OpenAI image")
	}
	data, err := base64.StdEncoding.DecodeString(response.Data[0].Image)
	if err != nil || len(data) == 0 || len(data) > maxImageBytes {
		return result, errors.New("invalid OpenAI image")
	}
	result.Content = data
	return result, nil
}
