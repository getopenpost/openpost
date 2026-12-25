package handlers

// imageEditorPresetKeys names the network formats designs can be made in.
func imageEditorPresetKeys() []string {
	keys := make([]string, 0, len(imageEditorPresets))
	for _, preset := range imageEditorPresets {
		keys = append(keys, preset.Key)
	}
	return keys
}

func imageEditorReferenceGuides() []map[string]any {
	return []map[string]any{
		{"name": "batches", "rules": []string{
			"image_edit takes up to 50 actions {kind, args}, kept as one undo step. All problems are reported together and nothing changes until the list is valid; dry_run checks it without changing anything",
			"Refer to earlier results: \"$1.id\" is the id action 1 made, \"$2.ids[0]\" one of several, and with ref \"card\" also \"$card.id\"",
			"Commands find layers by id, or by name when one layer has it; with page_id left out they use the page on screen",
			"background.remove and image.generate are slow: the reply may say pending, so read editor_work_status with the request id",
			"The original actions with target_id and value still work and are listed with kind action; prefer the commands",
		}},
		{"name": "layout", "rules": []string{
			"Positions are page pixels from the top left. Lengths also take percentages such as \"50%\"",
			"at places a layer by a corner, edge or the center inside the margins (8% unless margin is given); grid places it in a cell; below, above, right_of and left_of place it next to another layer",
			"In design.compose, layers without a position are stacked in order at the top, middle or bottom, so a page usually needs no coordinates",
			"Text has a role: title, subtitle, body or small. It takes the brand font when there is one, a color that reads on the background, and shrinks to its box. fits:false means it is still too long: shorten it",
			"Pictures: media takes an id or a file name of the media library. fit fill crops to the box around focus, such as \"top\" or {x, y} from 0 to 1",
			"Name the layers you will fill later, for example Title and Photo: design.fill finds them by name",
		}},
		{"name": "one_tab_many_projects", "rules": []string{
			"A visible editor tab must stay open; designs are drawn in the browser",
			"project_create or project_open switches the connected tab to another design and keeps its session_id; poll editor_context until project_id matches",
			"design.fill and design.copies with as \"designs\" create separate designs without leaving the open one",
		}},
	}
}

func imageEditorReferenceRecipes() []map[string]any {
	return []map[string]any{
		{"name": "Make a carousel", "steps": []string{
			"image_edit with one design.compose: format, a shared background or one per page, and pages with their layers",
			"image_edit design.check, and send back the fix of each finding you agree with",
			"preview_render {all_pages: true} and look at every page",
			"export_start {format: \"png\", all_pages: true}, then export_status until it completes; files has the media_id of each page",
		}},
		{"name": "Make one card per row", "steps": []string{
			"Design one page and name the layers that change, or find a template with library_search",
			"image_edit design.fill {rows: [{Title: \"Monday\", Photo: \"monday.jpg\"}, ...]}, with template for a template; up to 35 pages, or 50 rows as separate designs with as \"designs\"",
			"Read does_not_fit in the result and shorten those texts, then preview_render {all_pages: true}",
		}},
		{"name": "Sizes for other networks", "steps": []string{
			"image_edit design.copies {formats: [\"instagram-square\", \"story-reel-slide\", \"x-landscape\"]} makes a design for each and keeps this one",
			"project_open each new design, preview_render, and correct what moved badly",
		}},
		{"name": "Put a subject on a new background", "steps": []string{
			"image_edit image.add the photo, then background.remove {layer_id}",
			"page.background with a color, gradient or picture, and layer.effects for a soft shadow",
			"preview_render and look at the edges",
		}},
		{"name": "Correct a design", "steps": []string{
			"image_inspect {view: \"compact\"}",
			"One image_edit with every change, then preview_render",
			"editor_history_undo if the result is wrong",
		}},
	}
}
