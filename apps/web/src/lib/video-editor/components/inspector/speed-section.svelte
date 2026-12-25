<!-- Speed: rate, play backwards and the speed curve. -->
<script lang="ts">
	import { NumberControl, Section, SwitchRow } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { targetsLocked } from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sharedNumber, sharedValue } from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import {
		cancelReverseConform,
		conformReversePreview,
		reverseConformStatus,
		subscribeReverseConform,
		type ReverseConformStatus
	} from '#lib/video-editor/media/reverse-conform-service.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { setItemsReversed, setItemsSpeedLive } from '#lib/video-editor/timeline/actions/items.ts';
	import { createPropertyGesture } from '#lib/video-editor/timeline/actions/property-gesture.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { getSynchronizedLinkedItems } from '#lib/video-editor/timeline/utils/linked-items.ts';
	import { Button } from '@openpost/ui/components/button';
	import SpeedRampEditor from '../speed-ramp-editor.svelte';

	let {
		items,
		primaryId,
		defaultOpen,
		onedit
	}: {
		items: TimelineItem[];
		primaryId: string;
		defaultOpen: boolean;
		onedit: () => void;
	} = $props();

	const locked = $derived(targetsLocked(items));
	const ids = $derived(items.map((item) => item.id));
	const speed = $derived(sharedNumber(items, (item) => item.speed ?? 1, 0.005));
	const reversed = $derived(sharedValue(items, (item) => item.isReversed === true));
	const primaryVideo = $derived(
		items.find((item) => item.id === primaryId && item.type === 'video') ??
			items.find((item) => item.type === 'video')
	);
	const curveItem = $derived(items.find((item) => item.id === primaryId) ?? items[0]);
	const canEditCurve = $derived.by(() => {
		if (!curveItem) return false;
		const synchronized = new Set(
			getSynchronizedLinkedItems(timelineStore.items, curveItem.id).map((item) => item.id)
		);
		return items.every((item) => synchronized.has(item.id));
	});
	let conform = $state<ReverseConformStatus>({ state: 'idle', progress: 0 });
	let blockedFit = $state.raw<{ idsKey: string; rate: number } | null>(null);
	const idsKey = $derived(ids.join(','));
	const keepOtherClipsInPlace = $derived(editorSettings.speedKeepOtherClipsInPlace);

	$effect(() => {
		const mediaId = primaryVideo?.isReversed ? primaryVideo.mediaId : undefined;
		if (!mediaId) return;
		conform = reverseConformStatus(mediaId);
		return subscribeReverseConform(mediaId, (status) => (conform = status));
	});

	const baseSpeedGesture = createPropertyGesture({
		enabled: () => !locked && items.length > 0,
		command: () => ({ type: 'SET_ITEMS_SPEED', payload: { ids } }),
		write: (value, _phase, baseline) => {
			const result = setItemsSpeedLive(ids, value, {
				ripple: !editorSettings.speedKeepOtherClipsInPlace,
				baseline
			});
			blockedFit =
				result.blocked && result.minFittingRate !== undefined
					? { idsKey, rate: result.minFittingRate }
					: null;
		},
		onedit: () => onedit()
	});

	const speedGesture = {
		...baseSpeedGesture,
		oncancel() {
			blockedFit = null;
			baseSpeedGesture.oncancel?.();
		}
	};

	function setReversed(next: boolean): void {
		const changed = setItemsReversed(ids, next);
		if (changed.length === 0) return;
		onedit();
		if (!next) return;
		for (const item of items) {
			const media = item.type === 'video' && item.mediaId ? mediaPool.get(item.mediaId) : undefined;
			if (media?.tags.includes('video')) void conformReversePreview(media).catch(() => undefined);
		}
	}

	const summary = $derived(
		[
			speed === null ? m.common_mixed() : speed !== 1 ? `${speed.toFixed(2)}×` : '',
			reversed ? m.video_editor_clip_reverse() : '',
			items.some((item) => item.speedRamp?.length) ? m.video_editor_clip_speed_curve() : ''
		]
			.filter(Boolean)
			.join(', ') || undefined
	);
</script>

<Section id="inspector.speed" label={m.video_editor_clip_speed()} {summary} {defaultOpen}>
	<div class="flex flex-col px-2.5" data-testid="clip-playback-section">
		<NumberControl
			label={m.video_editor_clip_rate()}
			disabled={locked}
			value={speed}
			defaultValue={1}
			min={0.1}
			max={10}
			step={0.01}
			unit="×"
			{...speedGesture}
		/>
		{#if blockedFit && blockedFit.idsKey === idsKey}
			<p class="py-1 text-xs text-[var(--video-editor-warning-text)]" role="status">
				{m.video_editor_clip_speed_blocked_fit({ rate: blockedFit.rate.toFixed(2) })}
			</p>
		{/if}
		<SwitchRow
			label={m.video_editor_clip_speed_keep_in_place()}
			checked={keepOtherClipsInPlace}
			disabled={locked}
			onchange={(next) => {
				editorSettings.set('speedKeepOtherClipsInPlace', next);
				blockedFit = null;
			}}
		/>
		<SwitchRow
			label={m.video_editor_clip_reverse()}
			checked={reversed}
			disabled={locked}
			onchange={setReversed}
		/>
		{#if primaryVideo?.isReversed && (conform.state === 'preparing' || conform.state === 'rendering')}
			<div
				class="flex items-center gap-2 py-1 text-xs text-[var(--video-editor-muted)]"
				role="status"
			>
				<span class="min-w-0 flex-1 truncate">
					{m.video_editor_clip_reverse_preparing()} · {Math.round(conform.progress * 100)}%
				</span>
				<Button
					type="button"
					size="xs"
					variant="ghost"
					onclick={() => primaryVideo?.mediaId && cancelReverseConform(primaryVideo.mediaId)}
					>{m.common_cancel()}</Button
				>
			</div>
		{:else if primaryVideo?.isReversed && (conform.state === 'error' || conform.state === 'canceled')}
			<p class="py-1 text-xs text-[var(--video-editor-warning-text)]" role="status">
				{m.video_editor_clip_reverse_fallback()}
			</p>
		{/if}
	</div>
	{#if canEditCurve && curveItem}
		<SpeedRampEditor itemId={curveItem.id} itemIds={ids} ripple={!keepOtherClipsInPlace} {onedit} />
	{/if}
</Section>
