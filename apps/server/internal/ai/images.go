package ai

import "context"

// ImageProvider separates paid dispatch from safe reads of a saved receipt.
type ImageProvider interface {
	SubmitImage(context.Context, ImageRequest) (string, error)
	ImageStatus(context.Context, string, string) (ImageStatus, error)
	ImageResult(context.Context, string, string) ([]byte, error)
	ImageCost(context.Context, string, string) (*int64, error)
}

type ImageRequest struct {
	Model, UserID                               string
	Endpoint, Prompt, Quality, Size, Background string
	Source, Mask                                []byte
	// Mode, Options and RequestID apply to providers that describe their own
	// models. RequestID makes a repeated submission safe.
	Mode, RequestID string
	Options         map[string]any
}

type ImageStatus struct {
	State  string
	Failed bool
	// Message is what the provider says about a failure, when it says anything.
	Message string
}

type ImageModel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

const DefaultImageModel = "gpt-image-2.5-flare"

func ImageModels() []ImageModel {
	return []ImageModel{{DefaultImageModel, "GPT Image 2.5 Flare"}, {"gpt-image-2.5-sunburst", "GPT Image 2.5 Sunburst"}}
}

func ImageEndpoint(model string, edit bool) string {
	variant := "flare"
	if model == "gpt-image-2.5-sunburst" {
		variant = "sunburst"
	} else if model != DefaultImageModel {
		return ""
	}
	operation := "text-to-image"
	if edit {
		operation = "edit"
	}
	return "openai/gpt-image-2.5/" + variant + "/" + operation
}
