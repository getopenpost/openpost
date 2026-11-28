<script lang="ts">
	/**
	 * Segment easing editor anchored to a dope-sheet segment. Portalled to the
	 * body with collision flipping, so the timeline's scroll containers never
	 * clip it. Esc and outside clicks close it and focus returns to the segment.
	 */
	import * as Popover from '$lib/components/ui/popover';
	import KeyframeEasingEditor, { type SegmentEasingUpdate } from './keyframe-easing-editor.svelte';
	import type { EditorKeyframe } from '$lib/video-editor/timeline/keyframe-editor';
	import type { KeyframeProperty } from '$lib/video-editor/project/types';

	let {
		anchor,
		keyframe,
		endFrame,
		property,
		selectedFrames,
		onchange,
		onclose
	}: {
		/** The segment button the popover points at. */
		anchor: HTMLElement;
		keyframe: EditorKeyframe;
		endFrame: number;
		property: KeyframeProperty;
		selectedFrames: number[];
		onchange: (updates: SegmentEasingUpdate[]) => void;
		onclose: () => void;
	} = $props();
</script>

<Popover.Root
	open
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	<Popover.Content
		customAnchor={anchor}
		side="bottom"
		align="start"
		sideOffset={2}
		collisionPadding={8}
		class="video-editor-theme w-[19rem] border-0 bg-transparent p-0 text-[var(--video-editor-text)] shadow-none"
		data-segment-easing-popover
		onInteractOutside={(event) => {
			// The segment toggles the popover itself; let its own press decide.
			if (event.target instanceof Node && anchor.contains(event.target)) event.preventDefault();
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			if (anchor.isConnected) anchor.focus();
		}}
	>
		<KeyframeEasingEditor
			{keyframe}
			{endFrame}
			{property}
			{selectedFrames}
			{onchange}
			onpreview={() => {}}
			{onclose}
		/>
	</Popover.Content>
</Popover.Root>
