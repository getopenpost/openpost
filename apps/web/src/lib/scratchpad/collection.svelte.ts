import { createQuery } from '@tanstack/svelte-query';
import { schedulingPublicationsQueryOptions, type ScratchpadItem } from '@openpost/query-catalog';
import { m } from '#lib/paraglide/messages.js';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { notesQuery } from '#lib/query/scratchpad.ts';

// Keep one card per post. Once a linked post leaves Drafts, its plan gives
// way to the authored schedule. Its source material stays searchable in Create.
export function createCollection(workspace: () => string) {
	const result = createQuery(() => notesQuery(workspace()));
	const posts = createQuery(() =>
		schedulingPublicationsQueryOptions(schedulingQueryAPI, workspace(), {
			status: 'draft',
			limit: 50,
			allPages: true
		})
	);
	// Read both flags together. A skipped observer can miss the first successful load.
	const pending = $derived([result.isPending, posts.isPending].some(Boolean));
	const notes = $derived(result.data ?? []);
	const publicationTitles = $derived(
		new Map(
			(posts.data ?? []).map((p) => [
				p.id,
				p.source_text.trim() || p.title.trim() || m.common_untitled_post()
			])
		)
	);
	const linked = $derived(new Set(notes.map((n) => n.publication_id)));
	const drafts = $derived((posts.data ?? []).filter((post) => !linked.has(post.id)));
	const planning = $derived(
		notes.filter((n) => !n.publication_id || publicationTitles.has(n.publication_id))
	);
	function title(n: ScratchpadItem) {
		return (
			(n.publication_id && publicationTitles.get(n.publication_id)) ||
			n.draft_text ||
			n.text ||
			n.source_author ||
			n.source_excerpt ||
			n.source_url ||
			m.scratchpad_untitled()
		);
	}
	// Calendar already shows timed drafts in their own slots. Keep any earlier
	// idea date in Create without showing the same draft twice on Calendar.
	const byDay = $derived.by(() => {
		const timed = new Set(
			(posts.data ?? []).filter((post) => post.scheduled_at).map((post) => post.id)
		);
		const days = new Map<string, ScratchpadItem[]>();
		for (const item of planning) {
			if (!item.planned_date || (item.publication_id && timed.has(item.publication_id))) continue;
			const group = days.get(item.planned_date) ?? [];
			group.push(item);
			days.set(item.planned_date, group);
		}
		return days;
	});
	return {
		get pending() {
			return pending;
		},
		get error() {
			return result.error ?? posts.error;
		},
		get notes() {
			return notes;
		},
		get planning() {
			return planning;
		},
		get allDrafts() {
			return posts.data ?? [];
		},
		get drafts() {
			return drafts;
		},
		get publicationTitles() {
			return publicationTitles;
		},
		get byDay() {
			return byDay;
		},
		title,
		retry() {
			void result.refetch();
			void posts.refetch();
		}
	};
}
