package publicationbuilder

import (
	"maps"
	"slices"

	"github.com/openpost/backend/internal/ai"
	"github.com/openpost/backend/internal/memes"
)

var screenshotFamilies = []string{"messages", "group-chat", "receipt", "status-page"}

// optionPlansSchema offers only pictures that this build can really produce.
func optionPlansSchema(build *optionBuild) *ai.JSONSchema {
	accounts := build.context.Accounts
	pictures := slices.ContainsFunc(accounts, func(account optionAccount) bool { return account.Pictures })
	videos := slices.ContainsFunc(accounts, func(account optionAccount) bool { return account.Videos })
	kinds := []string{"none"}
	if slices.ContainsFunc(build.context.Sources, func(source SourceMaterial) bool { return source.Publishable && source.MIMEType != "" }) {
		kinds = append(kinds, "use_source")
	}
	if pictures {
		kinds = append(kinds, "template", "attach_image")
	}
	if videos {
		kinds = append(kinds, "attach_video")
	}
	if len(build.catalog.Templates) > 0 {
		kinds = append(kinds, "meme")
	}
	// Listing every meme id here makes the provider compile a much larger schema,
	// which costs seconds on the first build. checkPlan rejects unknown ids.
	image := schemaObject(map[string]any{
		"kind": enum(kinds...), "template_id": schemaString(0, 80), "source_ref": schemaString(0, 160), "brief": schemaString(0, 800),
	}, "kind", "template_id", "source_ref", "brief")
	option := schemaObject(map[string]any{
		"label": schemaString(1, 100), "point": schemaString(1, 600), "opening": schemaString(1, 300), "shape": schemaString(1, 200), "image": image,
	}, "label", "point", "opening", "shape", "image")
	return &ai.JSONSchema{Name: "openpost_four_post_plans", Schema: schemaObject(map[string]any{"options": schemaArray(option, optionCount, optionCount)}, "options")}
}

// optionDraftSchema asks one writer for the words and only the extra fields its
// plan and accounts need. A replacement also names itself, because it leaves its
// plan behind.
func optionDraftSchema(build *optionBuild, plan optionPlan, templates []memes.Template, replacement bool) *ai.JSONSchema {
	accounts := build.context.Accounts
	names := make([]string, 0, len(accounts))
	parts := 1
	titled, uploads := false, false
	for _, account := range accounts {
		names = append(names, account.Account)
		parts = max(parts, account.MaxParts)
		titled = titled || account.NeedsTitle
		uploads = uploads || account.Needs != ""
	}
	version := map[string]any{"account": enum(names...), "parts": schemaArray(schemaString(0, maxCanonicalCharacters), 1, parts)}
	draft := map[string]any{"text": schemaString(0, maxCanonicalCharacters)}
	if replacement {
		draft["label"], draft["point"] = schemaString(1, 100), schemaString(1, 600)
	}
	if titled {
		draft["title"], version["title"] = schemaString(1, 300), schemaString(0, 300)
	}
	if uploads {
		draft["upload_brief"] = schemaString(1, 800)
	}
	draft["versions"] = schemaArray(schemaObject(version, slices.Sorted(maps.Keys(version))...), 0, len(accounts))
	switch plan.Image.Kind {
	case "meme":
		draft["captions"] = schemaArray(schemaString(0, 200), templates[0].Lines, templates[0].Lines)
		draft["alt_text"] = schemaString(1, 500)
	case "template":
		draft["scene"], draft["alt_text"] = sceneSchema(plan.Image.TemplateID), schemaString(1, 500)
	}
	return &ai.JSONSchema{Name: "openpost_post_option", Schema: schemaObject(draft, slices.Sorted(maps.Keys(draft))...)}
}

func enum(values ...string) map[string]any { return map[string]any{"type": "string", "enum": values} }
func integer(minimum, maximum int) map[string]any {
	return map[string]any{"type": "integer", "minimum": minimum, "maximum": maximum}
}
func sceneSchema(family string) map[string]any {
	switch family {
	case "receipt":
		item := schemaObject(map[string]any{"id": schemaString(1, 80), "name": schemaString(1, 200), "quantity": integer(1, 999), "amount_cents": integer(0, 99999999)}, "id", "name", "quantity", "amount_cents")
		return schemaObject(map[string]any{"receipt": schemaObject(map[string]any{"business": schemaString(1, 150), "address": schemaString(0, 300), "timestamp": schemaString(0, 100), "order": schemaString(0, 100), "currency": enum("USD", "EUR", "GBP", "BRL", "JPY"), "tax_percent": map[string]any{"type": "number", "minimum": 0, "maximum": 100}, "custom_total": schemaString(0, 100), "footer": schemaString(0, 500), "items": schemaArray(item, 1, 12)}, "business", "address", "timestamp", "order", "currency", "tax_percent", "custom_total", "footer", "items")}, "receipt")
	case "status-page":
		update := schemaObject(map[string]any{"id": schemaString(1, 80), "stage": schemaString(1, 80), "text": schemaString(1, 2000), "timestamp": schemaString(0, 100)}, "id", "stage", "text", "timestamp")
		return schemaObject(map[string]any{"status_page": schemaObject(map[string]any{"name": schemaString(1, 150), "headline": schemaString(1, 200), "severity": enum("operational", "degraded", "outage"), "updates": schemaArray(update, 1, 12)}, "name", "headline", "severity", "updates")}, "status_page")
	default:
		person := schemaObject(map[string]any{"id": schemaString(1, 80), "name": schemaString(1, 100)}, "id", "name")
		message := schemaObject(map[string]any{"id": schemaString(1, 80), "sender_id": schemaString(1, 80), "text": schemaString(1, 2000)}, "id", "sender_id", "text")
		return schemaObject(map[string]any{"conversation": schemaObject(map[string]any{"name": schemaString(1, 100), "timestamp": schemaString(0, 100), "show_header": map[string]any{"type": "boolean"}, "read_receipt": schemaString(0, 100), "self_id": schemaString(1, 80), "people": schemaArray(person, 2, 12), "messages": schemaArray(message, 1, 12)}, "name", "timestamp", "show_header", "read_receipt", "self_id", "people", "messages")}, "conversation")
	}
}
