import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { publicationPreviewMedia, publicationPreviewText } from '#lib/publication-preview.ts';

type Publication = components['schemas']['PublicationResponse'];

const OFFERED = 5;

export interface SlotDraft {
	publication: Publication;
	words: string;
	platforms: string[];
	/** What it still needs. Empty when it can be scheduled from here. */
	missing: string;
}

/** What a draft still needs before anything else can be checked. */
export function draftMissing(publication: Publication): string {
	const hasWords = Boolean(
		publication.source_text.trim() || publication.segments?.some((segment) => segment.body.trim())
	);
	if (!hasWords && !publicationPreviewMedia(publication)) return m.posts_no_words();
	return publication.renditions?.length ? '' : m.posts_no_account();
}

/**
 * The drafts worth offering for a free time: the ones without a date, those that can go out
 * first, then the most recently edited.
 */
export function slotDrafts(publications: readonly Publication[]): SlotDraft[] {
	const edited = (publication: Publication) =>
		Date.parse(publication.updated_at || publication.created_at) || 0;
	return publications
		.filter((publication) => publication.status === 'draft' && !publication.scheduled_at)
		.map((publication) => ({
			publication,
			words: publicationPreviewText(publication).slice(0, 160) || m.common_untitled_post(),
			platforms: [...new Set((publication.renditions ?? []).map(({ platform }) => platform))],
			missing: draftMissing(publication)
		}))
		.sort(
			(a, b) =>
				Number(Boolean(a.missing)) - Number(Boolean(b.missing)) ||
				edited(b.publication) - edited(a.publication)
		)
		.slice(0, OFFERED);
}
