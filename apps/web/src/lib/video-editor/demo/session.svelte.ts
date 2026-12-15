import { analyzeActivity } from './activity-analysis-client.ts';
import type { Suggestion } from './activity-detector.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { resolveMediaBlob } from '../media/resolve-media-blob.ts';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import type { TimelineItem, FocusZoom } from '../project/types.ts';

interface DemoSession {
	target: null | { itemId: string; kind: 'focus' | 'pointer'; focusId?: string };
	editing: string | null;
	selectedFocusId: string | null;
	review: boolean;
	preview: { itemId: string; focus: FocusZoom } | null;
	analysis: null | {
		itemId: string;
		key: string;
		progress: number;
		status: 'running' | 'complete' | 'failed';
		suggestions: Suggestion[];
	};
}
export const demoSession = $state<DemoSession>({
	target: null,
	editing: null,
	selectedFocusId: null,
	review: false,
	analysis: null,
	preview: null
});
let controller: AbortController | undefined;
export function cancelActivity() {
	controller?.abort();
	controller = undefined;
	demoSession.analysis = null;
	demoSession.review = false;
	demoSession.preview = null;
}
export function activityKey(item: TimelineItem) {
	return JSON.stringify([
		item.id,
		item.mediaId,
		item.videoStreamIndex,
		getItemSourceSpanSeconds(item, timelineStore.fps)
	]);
}
export function startActivity(item: TimelineItem, review: boolean) {
	const media = item.mediaId && mediaPool.get(item.mediaId),
		span = getItemSourceSpanSeconds(item, timelineStore.fps);
	if (!media || !span) return false;
	cancelActivity();
	const job = (controller = new AbortController());
	demoSession.analysis = {
		itemId: item.id,
		key: activityKey(item),
		status: 'running',
		progress: 0,
		suggestions: []
	};
	demoSession.review = review;
	const state = demoSession.analysis;
	void resolveMediaBlob(media, { signal: job.signal })
		.then((blob) =>
			analyzeActivity(
				{ blob, ...span, stream: item.videoStreamIndex },
				job.signal,
				(n) => (state.progress = n)
			)
		)
		.then((results) => {
			if (job.signal.aborted) return;
			state.status = 'complete';
			state.progress = 1;
			state.suggestions = results;
		})
		.catch(() => {
			if (!job.signal.aborted) state.status = 'failed';
		});
	return true;
}

export function suggestedZoom(s: Suggestion): FocusZoom {
	const r = s.region;
	return {
		id: s.id,
		start: s.start,
		end: s.end,
		target: { x: r.x + r.width / 2, y: r.y + r.height / 2 },
		zoom: Math.min(2.5, Math.max(1.2, 0.72 / Math.max(r.width, r.height))),
		motion: 'smooth'
	};
}
