<script lang="ts">
	/**
	 * Edit timeline host for the keyframe editor: a resizable bottom sheet
	 * under the tracks whose lanes line up with the timeline ruler, for the
	 * selected clip.
	 */
	import { m } from '$lib/paraglide/messages';
	import { ThemeIcon } from '$lib/themes/icons';
	import * as Popover from '$lib/components/ui/popover';
	import PanelResizeHandle from '$lib/components/panel-resize-handle.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { editorSettings } from '$lib/video-editor/settings/editor-settings.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { fitKeyframeSpanToViewport } from '$lib/video-editor/timeline/timeline-viewport';
	import type { KeyframeProperty, TimelineItem } from '$lib/video-editor/project/types';
	import KeyframeEditor from './keyframe-editor/keyframe-editor.svelte';
	import { itemKeyframeRows } from './keyframe-editor/keyframe-rows';
	import { keyframeSheet } from '$lib/video-editor/timeline/stores/keyframe-sheet-store.svelte';
	import PropertyRuntimePanel from './property-runtime-panel.svelte';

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

	function fit(frames: number[]): void {
		const { level, targetScrollLeft } = fitKeyframeSpanToViewport({
			frames,
			fallbackFrom: item.from,
			fallbackTo: item.from + item.durationInFrames - 1,
			fps: editorSession.fps,
			availableWidth: Math.max(1, viewportWidth - headerWidth - 50),
			scrollBase: headerWidth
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
			<Popover.Root>
				<Popover.Trigger
					class="inline-flex h-6 shrink-0 items-center rounded px-1.5 text-[12px] text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
				>
					{m.video_editor_expression_title()}
				</Popover.Trigger>
				<Popover.Content
					side="top"
					align="end"
					class="video-editor-theme max-h-[min(70vh,36rem)] w-[26rem] overflow-y-auto border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0 text-[var(--video-editor-text)]"
				>
					<PropertyRuntimePanel
						{item}
						items={timelineStore.items}
						availableProperties={properties}
						currentFrame={timelineStore.currentFrame}
						fps={timelineStore.fps}
						{onedit}
					/>
				</Popover.Content>
			</Popover.Root>
			<button
				type="button"
				class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
				aria-label={m.video_editor_keyframe_close()}
				title={m.video_editor_keyframe_close()}
				onclick={() => keyframeSheet.setOpen(false)}
			>
				<ThemeIcon role="close" class="size-3.5" />
			</button>
		{/snippet}
	</KeyframeEditor>
</div>
