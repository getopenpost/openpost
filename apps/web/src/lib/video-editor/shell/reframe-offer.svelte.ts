/*
 * Offers Fill once per project when a clip placed on the timeline points the
 * other way from the frame (16:9 footage in a 9:16 project, or the reverse).
 * Fit, the placement default, stays when the toast is dismissed.
 */
import { untrack } from 'svelte';
import { m } from '#lib/paraglide/messages.js';
import { dismissToast, showToast } from '#lib/toast.ts';
import { editorSession } from '../editor.svelte';
import { editorCommands } from '../commands/registry';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { crossesOrientation, reframeSourceSize } from '../timeline/actions/reframe';

/** Projects already offered a reframe in this tab. */
const offered = new Set<string>();

/** Call during component setup; watches placements for the open project. */
export function offerReframeOnPlacement(projectId: () => string): void {
	let baselineKey = '';
	let seen = new Set<string>();
	let activeOffer: { toastId: string | number; itemId: string } | null = null;

	function dismissActive(): void {
		if (!activeOffer) return;
		dismissToast(activeOffer.toastId);
		activeOffer = null;
	}

	$effect(() => {
		const key = `${projectId()}:${sequenceStore.activeSequenceId ?? ''}`;
		const items = timelineStore.items;
		const loading = editorSession.loading;
		const frame = { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
		untrack(() => {
			const previous = seen;
			seen = new Set(items.map((item) => item.id));
			// Loading a project or switching sequences is not a placement.
			if (loading || key !== baselineKey) {
				dismissActive();
				baselineKey = loading ? '' : key;
				return;
			}
			if (activeOffer && !seen.has(activeOffer.itemId)) {
				dismissActive();
			}
			const id = projectId();
			if (offered.has(id)) return;
			const placed = items.find((item) => {
				if (previous.has(item.id)) return false;
				const size = reframeSourceSize(item);
				return size !== null && crossesOrientation(size, frame);
			});
			if (!placed) return;
			offered.add(id);
			const size = reframeSourceSize(placed)!;
			const toastId = showToast(
				size.width > size.height
					? m.video_editor_reframe_offer_wide()
					: m.video_editor_reframe_offer_tall(),
				'neutral',
				{
					duration: Number.POSITIVE_INFINITY,
					closeButton: true,
					actionLabel: m.video_editor_reframe_offer_fill(),
					onAction: () => {
						activeOffer = null;
						void editorCommands.invoke('clips.reframe', { mode: 'fill', itemIds: [placed.id] });
					}
				}
			);
			activeOffer = { toastId, itemId: placed.id };
		});
	});
	// The offer never times out, so leaving the editor must close it.
	$effect(() => dismissActive);
}
