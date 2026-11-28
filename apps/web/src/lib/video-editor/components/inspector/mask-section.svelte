<!-- Use a shape as a mask for the layers below it on its track. -->
<script lang="ts">
	import {
		EditorSwitch,
		NumberControl,
		Section,
		SegmentedRow,
		SwitchRow
	} from '$lib/components/editor-density';
	import { m } from '$lib/paraglide/messages';
	import {
		numberFieldGesture,
		targetsLocked
	} from '$lib/video-editor/inspector/inspector-gestures';
	import { sharedNumber, sharedValue } from '$lib/video-editor/inspector/resolved-at-playhead';
	import type { TimelineItem } from '$lib/video-editor/project/types';
	import { updateItemProperties } from '$lib/video-editor/timeline/actions/items';
	import { executeAtomicBoolean } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { hasPathVertexKeyframes } from '$lib/video-editor/timeline/path-vertex-keyframes';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const isMask = $derived(sharedValue(items, (item) => item.isMask === true));
	const maskType = $derived(sharedValue(items, (item) => item.maskType ?? 'clip'));
	// An open path with animated vertices cannot be closed into a mask.
	const cannotMask = $derived(
		items.some(
			(item) =>
				!item.isMask &&
				item.pathClosed === false &&
				item.shapeType === 'path' &&
				hasPathVertexKeyframes(item.keyframes)
		)
	);

	function commit(patch: (item: TimelineItem) => Partial<TimelineItem>): void {
		if (locked) return;
		const changed = executeAtomicBoolean('UPDATE_SHAPE_MASK', () =>
			items
				.map((item) => updateItemProperties(item.id, patch(item), 'UPDATE_SHAPE_MASK'))
				.some(Boolean)
		);
		if (changed) onedit();
	}

	function setMask(enabled: boolean): void {
		if (enabled && cannotMask) return;
		commit((item) => ({
			isMask: enabled,
			blendMode: enabled ? 'normal' : undefined,
			maskType: enabled ? 'clip' : undefined,
			maskFeather: enabled ? 0 : undefined,
			maskOpacity: enabled ? 100 : undefined,
			maskInvert: enabled ? false : undefined,
			pathClosed: enabled ? true : item.pathClosed
		}));
	}

	function setType(next: 'clip' | 'alpha'): void {
		commit((item) => ({
			maskType: next,
			maskFeather: next === 'alpha' ? Math.max(10, item.maskFeather ?? 0) : 0
		}));
	}

	const targets = { items: () => items, onedit: () => onedit() };
	const featherGesture = numberFieldGesture(targets, 'UPDATE_SHAPE_MASK', 'maskFeather', (value) =>
		Math.max(0, Math.min(100, value))
	);
	const opacityGesture = numberFieldGesture(targets, 'UPDATE_SHAPE_MASK', 'maskOpacity', (value) =>
		Math.max(0, Math.min(100, value))
	);
</script>

<Section
	id="inspector.mask"
	label={m.video_editor_shape_use_as_mask()}
	summary={isMask ? m.video_editor_shape_mask_on() : undefined}
	{defaultOpen}
>
	{#snippet actions()}
		<EditorSwitch
			label={m.video_editor_shape_use_as_mask()}
			checked={isMask}
			disabled={locked || cannotMask}
			onchange={setMask}
		/>
	{/snippet}
	<div class="flex flex-col px-2.5">
		{#if isMask !== false}
			<SegmentedRow
				label={m.video_editor_shape_mask_type()}
				value={maskType}
				disabled={locked}
				options={[
					{ value: 'clip', label: m.video_editor_shape_mask_clip() },
					{ value: 'alpha', label: m.video_editor_shape_mask_alpha() }
				]}
				onchange={setType}
			/>
			{#if maskType === 'alpha'}
				<NumberControl
					label={m.video_editor_shape_mask_feather()}
					disabled={locked}
					value={sharedNumber(items, (item) => item.maskFeather ?? 10)}
					defaultValue={10}
					min={0}
					max={100}
					step={1}
					unit="px"
					{...featherGesture}
				/>
			{/if}
			<NumberControl
				label={m.video_editor_shape_mask_opacity()}
				disabled={locked}
				value={sharedNumber(items, (item) => item.maskOpacity ?? 100)}
				defaultValue={100}
				min={0}
				max={100}
				step={1}
				unit="%"
				{...opacityGesture}
			/>
			<SwitchRow
				label={m.video_editor_shape_mask_invert()}
				checked={sharedValue(items, (item) => item.maskInvert === true)}
				disabled={locked}
				onchange={(next) => commit(() => ({ maskInvert: next }))}
			/>
		{:else}
			<p class="py-1 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shape_mask_scope()}
			</p>
		{/if}
	</div>
</Section>
