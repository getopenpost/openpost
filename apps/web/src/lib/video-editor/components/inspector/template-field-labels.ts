/** Display names for template fields (stored as composition controls). */
import { m } from '#lib/paraglide/messages.js';
import type { CompositionControlProperty } from '#lib/video-editor/project/types.ts';
import type { CompositionControlCandidate } from '#lib/video-editor/sequences/composition-controls.ts';

/** The name of one line of a multi-line text template, as the Text section's Line switch shows. */
export function textLineLabel(index: number, count: number): string {
	if (count >= 3) {
		if (index === 0) return m.video_editor_text_span_eyebrow();
		if (index === 1) return m.video_editor_text_span_title();
		return m.video_editor_text_span_subtitle();
	}
	return index === 0 ? m.video_editor_text_span_title() : m.video_editor_text_span_subtitle();
}

export function templateFieldPropertyLabel(
	property: CompositionControlProperty,
	line?: { index: number; count: number }
): string {
	if (line) {
		const name = textLineLabel(line.index, line.count);
		return property === 'text.color'
			? m.video_editor_template_field_line_color({ line: name })
			: name;
	}
	switch (property) {
		case 'text.text':
			return m.video_editor_tool_text();
		case 'text.color':
			return m.video_editor_text_color();
		case 'shape.fillColor':
			return m.video_editor_template_field_fill_color();
		case 'shape.strokeColor':
			return m.video_editor_text_stroke_color();
		case 'image.mediaId':
			return m.common_image();
	}
}

function candidateLine(candidate: CompositionControlCandidate) {
	return candidate.spanIndex === undefined
		? undefined
		: { index: candidate.spanIndex, count: candidate.spanCount ?? candidate.spanIndex + 1 };
}

/** The menu label for a candidate: "Title", "Subtitle color", "Fill color". */
export function templateFieldCandidateLabel(candidate: CompositionControlCandidate): string {
	return templateFieldPropertyLabel(candidate.property, candidateLine(candidate));
}

/**
 * A new field is named after its layer, plus the line or property ("Lower Third subtitle",
 * "Card fill color"). Plain text keeps the layer name.
 */
export function defaultTemplateFieldName(candidate: CompositionControlCandidate): string {
	if (candidate.property === 'text.text' && candidate.spanIndex === undefined)
		return candidate.targetLabel;
	return `${candidate.targetLabel} ${templateFieldCandidateLabel(candidate).toLocaleLowerCase()}`;
}
