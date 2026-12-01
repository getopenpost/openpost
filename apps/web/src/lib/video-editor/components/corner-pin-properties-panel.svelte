<!-- Corner pin offsets per corner. Dragging the corners on the canvas edits the same values. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import {
		ControlRow,
		HintButton,
		ScrubField,
		Section
	} from '#lib/components/editor-density/index.ts';
	import type { TimelineItem, TimelineItemCornerPin } from '#lib/video-editor/project/types.ts';
	import {
		resolveCornerPinForSize,
		withCornerPinReferenceSize,
		type CornerPinKey,
		type CornerPinOffsets
	} from '#lib/video-editor/preview/corner-pin.ts';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';

	let {
		item,
		defaultOpen = false,
		onedit
	}: { item: TimelineItem; defaultOpen?: boolean; onedit: () => void } = $props();
	const locked = $derived(isTrackEffectivelyLocked(item.trackId, timelineStore.tracks));
	const width = $derived(Math.max(1, item.transform?.width ?? item.cornerPin?.referenceWidth ?? 1));
	const height = $derived(
		Math.max(1, item.transform?.height ?? item.cornerPin?.referenceHeight ?? 1)
	);
	const zero: CornerPinOffsets = {
		topLeft: [0, 0],
		topRight: [0, 0],
		bottomRight: [0, 0],
		bottomLeft: [0, 0]
	};
	const pin = $derived(resolveCornerPinForSize(item.cornerPin, width, height) ?? zero);
	const AXES = [0, 1] as const;
	const corners: Array<{ key: CornerPinKey; label: string }> = [
		{ key: 'topLeft', label: m.video_editor_corner_pin_top_left() },
		{ key: 'topRight', label: m.video_editor_corner_pin_top_right() },
		{ key: 'bottomRight', label: m.video_editor_corner_pin_bottom_right() },
		{ key: 'bottomLeft', label: m.video_editor_corner_pin_bottom_left() }
	];

	function commit(cornerPin: TimelineItemCornerPin | undefined): void {
		if (updateItemProperties(item.id, { cornerPin }, 'UPDATE_CORNER_PIN')) onedit();
	}

	function setCoordinate(corner: CornerPinKey, axis: 0 | 1, value: number): void {
		if (!Number.isFinite(value)) return;
		const nextCorner: [number, number] = [...pin[corner]];
		nextCorner[axis] = value;
		commit(withCornerPinReferenceSize({ ...pin, [corner]: nextCorner }, width, height));
	}
</script>

<Section
	id="inspector.corner-pin"
	label={m.video_editor_corner_pin()}
	summary={item.cornerPin ? m.video_editor_modified() : undefined}
	{defaultOpen}
>
	{#snippet actions()}
		<HintButton
			label={`${m.video_editor_corner_pin()}: ${m.video_editor_corner_pin_hint()}`}
			hint={m.video_editor_corner_pin_hint()}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5">
		{#each corners as corner (corner.key)}
			<ControlRow
				label={corner.label}
				disabled={locked}
				fieldsMinWidth="8.5rem"
				modified={pin[corner.key][0] !== 0 || pin[corner.key][1] !== 0}
				onreset={() =>
					commit(withCornerPinReferenceSize({ ...pin, [corner.key]: [0, 0] }, width, height))}
			>
				{#each AXES as axis (axis)}
					<ScrubField
						boxed
						prefix={axis === 0 ? 'X' : 'Y'}
						disabled={locked}
						ariaLabel={`${corner.label} ${axis === 0 ? 'X' : 'Y'}`}
						value={pin[corner.key][axis]}
						min={-2000}
						max={2000}
						step={1}
						precision={0}
						suffix="px"
						onValueCommit={(value) => setCoordinate(corner.key, axis, value)}
					/>
				{/each}
			</ControlRow>
		{/each}
	</div>
</Section>
