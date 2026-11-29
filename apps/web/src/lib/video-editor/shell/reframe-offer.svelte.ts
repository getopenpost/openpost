/*
 * Offers Fill once per project when a clip placed on the timeline points the
 * other way from the frame (16:9 footage in a 9:16 project, or the reverse).
 * Fit, the placement default, stays when the toast is dismissed.
 */
import { untrack } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { showToast } from '$lib/toast';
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
				baselineKey = loading ? '' : key;
				return;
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
			showToast(
				size.width > size.height
					? m.video_editor_reframe_offer_wide()
					: m.video_editor_reframe_offer_tall(),
				'neutral',
				{
					actionLabel: m.video_editor_reframe_offer_fill(),
					onAction: () =>
						void editorCommands.invoke('clips.reframe', { mode: 'fill', itemIds: [placed.id] })
				}
			);
		});
	});
}
