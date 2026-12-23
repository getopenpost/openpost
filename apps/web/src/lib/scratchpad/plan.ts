import type { ScratchpadItem } from '@openpost/query-catalog';

// Inspiration is someone else's material. An annotation alone does not make it a post.
export function isInspiration(note: ScratchpadItem) {
	return (
		!note.publication_id &&
		!note.draft_text?.trim() &&
		Boolean(note.source_url || note.source_excerpt)
	);
}

export function splitCapture(text: string) {
	const match = text.match(/https?:\/\/[^\s]+/iu);
	if (!match) return { text: text.trim() };
	try {
		const url = new URL(match[0]);
		if (!url.username && !url.password && url.hostname)
			return { source_url: url.href, text: text.replace(match[0], '').trim() };
	} catch {
		/* Keep malformed pasted text editable as a note. */
	}
	return { text: text.trim() };
}
