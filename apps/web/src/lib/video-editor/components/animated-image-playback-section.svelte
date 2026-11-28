<!-- Playback of animated images (GIF, APNG, WebP): speed and play backwards. -->
<script lang="ts">
	import { NumberControl, Section, SwitchRow } from '$lib/components/editor-density';
	import { m } from '$lib/paraglide/messages';
	import { isAnimatedImageMedia } from '$lib/video-editor/media/animated-image-plan';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import type { TimelineItem } from '$lib/video-editor/project/types';
	import {
		setAnimatedImagesReversed,
		setAnimatedImageSpeedLive
	} from '$lib/video-editor/timeline/actions/animated-image-playback';
	import { createPropertyGesture } from '$lib/video-editor/timeline/actions/property-gesture';
	import { sharedNumber, sharedValue } from '$lib/video-editor/inspector/resolved-at-playhead';
	import { targetsLocked } from '$lib/video-editor/inspector/inspector-gestures';

	let {
		items: selected,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const items = $derived(
		selected.filter(
			(item) => item.type === 'image' && isAnimatedImageMedia(mediaPool.get(item.mediaId ?? ''))
		)
	);
	const ids = $derived(items.map((item) => item.id));
	const locked = $derived(targetsLocked(items));
	const speed = $derived(sharedNumber(items, (item) => item.speed ?? 1, 0.005));
	const reversed = $derived(sharedValue(items, (item) => item.isReversed === true));

	const speedGesture = createPropertyGesture({
		enabled: () => !locked && items.length > 0,
		command: () => ({ type: 'SET_ANIMATED_IMAGE_SPEED', payload: { ids } }),
		write: (value) => {
			setAnimatedImageSpeedLive(ids, value);
		},
		onedit: () => onedit()
	});

	function setReversed(next: boolean): void {
		if (setAnimatedImagesReversed(ids, next).changed > 0) onedit();
	}
</script>

{#if items.length > 0}
	<Section
		id="inspector.animated-image"
		label={m.video_editor_clip_playback()}
		summary={speed !== 1 || reversed ? m.video_editor_modified() : undefined}
		{defaultOpen}
	>
		<div class="flex flex-col px-2.5" data-testid="animated-image-playback-section">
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
			<SwitchRow
				label={m.video_editor_clip_reverse()}
				checked={reversed}
				disabled={locked}
				onchange={setReversed}
			/>
		</div>
	</Section>
{/if}
