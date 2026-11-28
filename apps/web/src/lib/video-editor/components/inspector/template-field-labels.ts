/** Display names for template fields (stored as composition controls). */
import { m } from '$lib/paraglide/messages';
import type { CompositionControlProperty } from '$lib/video-editor/project/types';
import type { CompositionControlCandidate } from '$lib/video-editor/sequences/composition-controls';

export function templateFieldPropertyLabel(property: CompositionControlProperty): string {
	switch (property) {
		case 'text.text':
			return m.video_editor_template_field_text();
		case 'text.color':
			return m.video_editor_template_field_text_color();
		case 'shape.fillColor':
			return m.video_editor_template_field_fill_color();
		case 'shape.strokeColor':
			return m.video_editor_template_field_stroke_color();
	}
}

/** A new field is named after its layer, plus the property for colors ("Card fill color"). */
export function defaultTemplateFieldName(candidate: CompositionControlCandidate): string {
	return candidate.property === 'text.text'
		? candidate.targetLabel
		: `${candidate.targetLabel} ${templateFieldPropertyLabel(candidate.property).toLocaleLowerCase()}`;
}
