package ai

import (
	"encoding/json"
	"math"
	"strings"
)

// Standard prices checked 2027-01-01. Amounts below are microdollars.
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/guides/image-generation#calculating-costs
// https://openrouter.ai/typesafe/jev-1.13
const (
	lunaInput   = .10
	lunaOutput  = .50
	lunaSearch  = 10_000
	jevInput    = .042
	imageText   = 5
	imageInput  = 8
	imageOutput = 30
)

// Hold for uncached input and the requested output ceiling. One token per
// three bytes leaves room for schema punctuation and non-English text.
func tokenEstimate(model string, size int, media, output int64, searches int, decision bool) int64 {
	input := int64(128+size/3) + media
	if !decision && output <= 0 {
		output = 8192
	}
	var micros float64
	switch strings.TrimPrefix(model, "openai/") {
	case "gpt-6-luna":
		usd := lunaCost("gpt-6-luna", input, output, cacheTokens{}, searches, decision)
		micros = *usd * 1e6
	case "typesafe/jev-1.13":
		micros = float64(input) * jevInput
	default:
		// Operator-selected gateways have no price catalogue. Reserve at a
		// premium rate and use the gateway's actual cost when available.
		micros = float64(input)*8 + float64(output)*40 + float64(searches)*lunaSearch
	}
	return max(1, int64(math.Ceil(micros)))
}

func encodedSize(v any) int { b, _ := json.Marshal(v); return len(b) }

func partTokens(parts []MultimodalPart) int64 {
	var tokens int64
	for _, p := range parts {
		switch {
		case p.Image != nil:
			tokens += 2048
		case p.Video != nil:
			tokens += 32768
		case p.File != nil:
			tokens += int64(len(p.File.Data)/3) + 2048
		case p.Audio != nil:
			tokens += int64(len(p.Audio.Data)/256) + 256
		}
	}
	return tokens
}

func (r GenerateRequest) estimate() int64 {
	size := len(r.SystemPrompt) + len(r.UserPrompt) + encodedSize(r.ResponseSchema)
	media := partTokens(r.Parts) + int64(len(r.Images)*2048+len(r.Videos)*32768)
	for _, f := range r.Files {
		media += int64(len(f.Data)/3) + 2048
	}
	for _, a := range r.Audio {
		media += int64(len(a.Data)/256) + 256
	}
	searches := 0
	if r.WebSearch.Enabled {
		searches = max(1, r.WebSearch.MaxUses)
		media += int64(searches) * 8000
	}
	return tokenEstimate(r.Model, size, media, r.MaxOutputTokens, searches, false)
}

func (r ChatRequest) estimate() int64 {
	size := len(r.System) + encodedSize(r.Tools)
	var media int64
	for _, m := range r.Messages {
		size += len(m.Text) + len(m.Reasoning) + encodedSize(m.ToolCalls)
		media += partTokens(m.Parts)
	}
	return tokenEstimate(r.Model, size, media, r.MaxOutputTokens, 0, false)
}

func (r ImageRequest) estimate() int64 {
	// Quality and aspect ratio determine image output tokens. Auto can
	// select high quality. Include the reference and mask on edit requests.
	output := int64(6400)
	switch r.Quality {
	case "low":
		output = 512
	case "medium":
		output = 1664
	case "xhigh":
		output = 10000
	case "max":
		output = 16000
	}
	if r.Size != "square_hd" {
		output *= 2
	}
	inputs := int64(0)
	if len(r.Source) > 0 {
		inputs += 4096
	}
	if len(r.Mask) > 0 {
		inputs += 2048
	}
	return imagePrice(int64(len(r.Prompt)/3+32), inputs, output)
}

func imagePrice(text, images, output int64) int64 {
	return text*imageText + images*imageInput + output*imageOutput
}
