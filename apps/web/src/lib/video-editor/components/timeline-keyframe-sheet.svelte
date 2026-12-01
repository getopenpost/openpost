<script lang="ts">
	/**
	 * Edit timeline host for the keyframe editor: a resizable bottom sheet
	 * under the tracks whose lanes line up with the timeline ruler, for the
	 * selected clip.
	 */
	import { untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { fitKeyframeSpanToViewport } from '#lib/video-editor/timeline/timeline-viewport.ts';
	import type { KeyframeProperty, TimelineItem } from '#lib/video-editor/project/types.ts';
	import KeyframeEditor from './keyframe-editor/keyframe-editor.svelte';
	import { itemKeyframeRows } from './keyframe-editor/keyframe-rows';
	import { keyframeSheet } from '#lib/video-editor/timeline/stores/keyframe-sheet-store.svelte.ts';

	let {
		item,
		properties,
		headerWidth,
		timelineX,
		scrollLeft,
		pxPerFrame,
		viewportWidth,
		maxHeight,
		setCurrentFrame,
		onedit
	}: {
		item: TimelineItem;
		properties: KeyframeProperty[];
		/** Width of the track headers; the property column matches it. */
		headerWidth: number;
		/** Timeline content x of an absolute frame (track headers included). */
		timelineX: (frame: number) => number;
		scrollLeft: number;
		pxPerFrame: number;
		viewportWidth: number;
		maxHeight: number;
		setCurrentFrame: (frame: number) => void;
		onedit: () => void;
	} = $props();

	let height = $state(editorSettings.value.keyframeSheetHeight);
	const effectiveHeight = $derived(Math.max(160, Math.min(height, maxHeight)));
	const rows = $derived(itemKeyframeRows(item, properties));
	const timeScale = $derived({
		pxPerFrame,
		frameToX: (frame: number) => timelineX(frame) - scrollLeft - headerWidth
	});

	/** Absolute frames of every key on the item. */
	function keyFrames(target: TimelineItem): number[] {
		const frames = new Set<number>();
		for (const track of Object.values(target.keyframes ?? {}))
			for (const frame of track?.frames ?? []) frames.add(target.from + frame);
		for (const keys of Object.values(target.vectorKeyframes ?? {}))
			for (const key of keys ?? []) frames.add(target.from + key.frame);
		return [...frames].toSorted((left, right) => left - right);
	}

	// Short animations open framed: keys closer than a key button's width cannot be told apart
	// or clicked at the zoom the timeline happened to be at.
	const MIN_KEY_GAP_PX = 28;
	let framedItemId: string | null = null;
	$effect(() => {
		const id = item.id;
		if (framedItemId === id) return;
		framedItemId = id;
		untrack(() => {
			const frames = keyFrames(item);
			const gaps = frames.slice(1).map((frame, index) => frame - frames[index]!);
			if (gaps.length > 0 && Math.min(...gaps) * pxPerFrame < MIN_KEY_GAP_PX) fit(frames);
		});
	});

	function fit(frames: number[]): void {
		const { level, targetScrollLeft } = fitKeyframeSpanToViewport({
			frames,
			fallbackFrom: item.from,
			fallbackTo: item.from + item.durationInFrames - 1,
			fps: editorSession.fps,
			availableWidth: Math.max(1, viewportWidth - headerWidth - 50),
			// The lanes start after the sticky track headers, so scroll position 0 shows frame 0.
			scrollBase: 0
		});
		timelineStore._setZoomLevel(level);
		timelineStore._setScrollPosition(targetScrollLeft);
	}
</script>

<div
	class="relative shrink-0 border-t border-[var(--video-editor-border)]"
	style:height="{effectiveHeight}px"
	data-keyframe-sheet
>
	<PanelResizeHandle
		edge="top"
		value={effectiveHeight}
		minimum={160}
		maximum={maxHeight}
		defaultValue={240}
		label={m.video_editor_keyframe_editor()}
		onresize={(value) => (height = value)}
		oncommit={(value) => editorSettings.set('keyframeSheetHeight', value)}
	/>
	<KeyframeEditor
		host="edit"
		{item}
		{rows}
		{timeScale}
		propertyColumnWidth={headerWidth}
		title={item.label}
		onscrub={setCurrentFrame}
		onfit={fit}
		{onedit}
	>
		{#snippet toolbarEnd()}
			<Tip label={m.video_editor_keyframe_close()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						aria-label={m.video_editor_keyframe_close()}
						onclick={() => keyframeSheet.setOpen(false)}
					>
						<ThemeIcon role="close" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
		{/snippet}
	</KeyframeEditor>
</div>
