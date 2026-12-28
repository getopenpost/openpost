/*
 * Offers Close gap right after a trim or a delete left a hole on the main video track, which plays
 * as black. It listens to finished edits, so nothing shows while a clip is being dragged. Letting
 * the offer go twice ends it for this session.
 */
import { untrack } from 'svelte';
import { formatNumber } from '#lib/components/editor-density/scrub-math.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { dismissToast, showToast } from '#lib/toast.ts';
import { editorCommands } from '../commands/registry';
import type { TimelineItem } from '../project/types';
import { canCloseGapAtPosition } from '../timeline/actions/items';
import type { TimeInterval } from '../timeline/actions/sync-lock-ripple';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import type { TimelineCommand, TimelineSnapshot } from '../timeline/commands/types';
import { holeLeftBy } from '../timeline/gap-closing';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';

const TIMES_REFUSED = 2;
const OFFER_MS = 8000;
const PICTURES = new Set<TimelineItem['type']>(['video', 'image', 'composition']);
let refused = 0;

interface Offer {
	id: string | number;
}

/** Where the offer appears. */
interface Notices {
	show: typeof showToast;
	dismiss: typeof dismissToast;
}

/** Another picture over the whole hole hides it, so there is nothing black to see. */
function coveredElsewhere(hole: TimeInterval, trackId: string, visible: ReadonlySet<string>) {
	return timelineStore.items.some(
		(item) =>
			item.trackId !== trackId &&
			visible.has(item.trackId) &&
			PICTURES.has(item.type) &&
			!item.disabled &&
			item.from <= hole.start &&
			item.from + item.durationInFrames >= hole.end
	);
}

function holeOnMainTrack(before: TimelineSnapshot) {
	const tracks = effectiveMediaTracks(timelineStore.tracks).filter(
		(track) => track.kind === 'video' && track.visible !== false
	);
	const main = tracks.toSorted((left, right) => right.order - left.order)[0];
	const hole = main && holeLeftBy(before.items, timelineStore.items, main.id);
	if (!hole || !canCloseGapAtPosition(main.id, hole.start)) return null;
	const visible = new Set(tracks.map((track) => track.id));
	return coveredElsewhere(hole, main.id, visible) ? null : { ...hole, trackId: main.id };
}

/** Call during component setup; watches the finished edits of the open timeline. */
export function offerToCloseGaps(
	notices: Notices = { show: showToast, dismiss: dismissToast }
): void {
	const seen = new WeakSet<TimelineCommand>();
	let shown: Offer | null = null;
	let undoSteps = commandHistory.undoStack.length;

	function withdraw(): void {
		const offer = shown;
		shown = null;
		if (offer) notices.dismiss(offer.id);
	}

	$effect(() => {
		const { undoStack } = commandHistory;
		untrack(() => {
			withdraw();
			const latest = undoStack.at(-1);
			const grew = undoStack.length >= undoSteps;
			undoSteps = undoStack.length;
			// Undo, redo and agents bring no new decision to help with.
			if (!latest || !grew || seen.has(latest.command)) return;
			seen.add(latest.command);
			const { type, payload } = latest.command;
			if (type === 'EDITOR_AGENT_EDIT' || payload?.agentRequest || refused >= TIMES_REFUSED) return;
			const hole = holeOnMainTrack(latest.beforeSnapshot);
			if (!hole) return;
			const seconds = Math.max(0.1, (hole.end - hole.start) / Math.max(1, timelineStore.fps));
			const offer: Offer = { id: '' };
			offer.id = notices.show(
				m.video_editor_gap_offer({ seconds: formatNumber(seconds, 1, getLocaleTag()) }),
				'neutral',
				{
					duration: OFFER_MS,
					closeButton: true,
					actionLabel: m.video_editor_close_gap(),
					onAction: () => {
						shown = null;
						void editorCommands.invoke('gap.close', { frame: hole.start, trackId: hole.trackId });
					},
					onClose: () => {
						if (shown !== offer) return;
						shown = null;
						refused += 1;
					}
				}
			);
			shown = offer;
		});
	});
	$effect(() => withdraw);
}
