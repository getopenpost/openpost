<!-- Frame: fit or fill the canvas, position, size and rotation of visual items. -->
<script lang="ts">
	import {
		ControlRow,
		NumberControl,
		ScrubField,
		Section,
		SegmentedRow
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import type { KeyframeProperty, TimelineItem } from '#lib/video-editor/project/types.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import {
		animatedPropertyGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { blurredBackdropOf, reframeItems } from '#lib/video-editor/timeline/actions/reframe.ts';
	import { setAnimatedProperties } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { executeAtomic } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import PropertyKeyframeButton from '../property-keyframe-button.svelte';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked(items));
	const frameWidth = $derived(sequenceStore.activeWidth);
	const frameHeight = $derived(sequenceStore.activeHeight);
	const resolved = $derived(resolveInActiveSequence(items));

	type BoxProperty = 'x' | 'y' | 'width' | 'height' | 'rotation';

	function valueOf(item: TimelineItem, property: BoxProperty): number {
		const transform = (resolved.get(item.id) ?? item).transform;
		if (property === 'width') return transform?.width ?? item.sourceWidth ?? frameWidth;
		if (property === 'height') return transform?.height ?? item.sourceHeight ?? frameHeight;
		return transform?.[property] ?? 0;
	}

	const x = $derived(sharedNumber(items, (item) => valueOf(item, 'x'), 0.1));
	const y = $derived(sharedNumber(items, (item) => valueOf(item, 'y'), 0.1));
	const width = $derived(sharedNumber(items, (item) => valueOf(item, 'width'), 0.1));
	const height = $derived(sharedNumber(items, (item) => valueOf(item, 'height'), 0.1));
	const rotation = $derived(sharedNumber(items, (item) => valueOf(item, 'rotation'), 0.01));
	const aspectLocked = $derived(
		items.length > 0 &&
			items.every((item) => item.transform?.aspectRatioLocked ?? item.type !== 'text')
	);
	const aspectLabel = $derived(
		aspectLocked ? m.video_editor_property_unlock_aspect() : m.video_editor_property_lock_aspect()
	);

	/** Media size, for Fit and Fill; text and shapes have no intrinsic size. */
	function sourceSize(item: TimelineItem): { width: number; height: number } | null {
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		const width = item.sourceWidth ?? media?.width;
		const height = item.sourceHeight ?? media?.height;
		return width && height ? { width, height } : null;
	}

	const fitsMedia = $derived(items.length > 0 && items.every((item) => sourceSize(item) !== null));

	function fittedBox(item: TimelineItem, mode: 'fit' | 'fill') {
		const size = sourceSize(item)!;
		const scale = (mode === 'fit' ? Math.min : Math.max)(
			frameWidth / size.width,
			frameHeight / size.height
		);
		return { width: Math.round(size.width * scale), height: Math.round(size.height * scale) };
	}

	const fitMode = $derived.by<'fit' | 'fill' | 'fit-blur' | null>(() => {
		if (!fitsMedia) return null;
		for (const mode of ['fit', 'fill'] as const) {
			if (
				items.every((item) => {
					const box = fittedBox(item, mode);
					return (
						Math.abs(valueOf(item, 'width') - box.width) < 1 &&
						Math.abs(valueOf(item, 'height') - box.height) < 1 &&
						Math.abs(valueOf(item, 'x')) < 0.5 &&
						Math.abs(valueOf(item, 'y')) < 0.5
					);
				})
			)
				return mode === 'fit' && items.every((item) => blurredBackdropOf(item)) ? 'fit-blur' : mode;
		}
		return null;
	});

	function sizeValues(property: 'width' | 'height', value: number, item: TimelineItem) {
		if (!aspectLocked) return { [property]: value };
		const currentWidth = valueOf(item, 'width');
		const currentHeight = valueOf(item, 'height');
		if (currentHeight <= 0 || currentWidth <= 0) return { [property]: value };
		const ratio = currentWidth / currentHeight;
		return property === 'width'
			? { width: value, height: Math.max(1, Math.round(value / ratio)) }
			: { width: Math.max(1, Math.round(value * ratio)), height: value };
	}

	const targets = { items: () => items, onedit: () => onedit() };
	const gestures = {
		x: animatedPropertyGesture(targets, (value) => ({ x: value })),
		y: animatedPropertyGesture(targets, (value) => ({ y: value })),
		width: animatedPropertyGesture(targets, (value, item) => sizeValues('width', value, item)),
		height: animatedPropertyGesture(targets, (value, item) => sizeValues('height', value, item)),
		rotation: animatedPropertyGesture(targets, (value) => ({ rotation: value }))
	};

	function apply(
		command: string,
		values: (item: TimelineItem) => Partial<Record<KeyframeProperty, number>>
	): void {
		if (locked) return;
		let changed = false;
		executeAtomic(command, () => {
			for (const item of items) {
				changed =
					setAnimatedProperties(
						item.id,
						timelineStore.currentFrame,
						values(item),
						() => autoKeyframeStore.recording
					) || changed;
			}
		});
		if (changed) onedit();
	}

	function setFit(mode: 'fit' | 'fill' | 'fit-blur'): void {
		if (mode === 'fit-blur') {
			if (locked) return;
			if (
				reframeItems(
					'fit-blur',
					items.map((item) => item.id)
				) > 0
			) {
				onedit();
			}
			return;
		}
		apply('FIT_CLIPS', (item) => ({ x: 0, y: 0, ...fittedBox(item, mode) }));
	}

	function naturalSize(item: TimelineItem) {
		const size = sourceSize(item);
		if (size) return fittedBox(item, 'fit');
		const side = Math.min(valueOf(item, 'width'), valueOf(item, 'height'));
		return { width: side, height: side };
	}

	function toggleAspectLock(): void {
		if (locked) return;
		const next = !aspectLocked;
		let changed = false;
		executeAtomic('SET_CLIP_ASPECT_LOCK', () => {
			for (const item of items) {
				changed =
					updateItemProperties(
						item.id,
						{ transform: { ...item.transform, aspectRatioLocked: next } },
						'SET_CLIP_ASPECT_LOCK'
					) || changed;
			}
		});
		if (changed) onedit();
	}

	const summary = $derived(
		fitMode === 'fit'
			? m.video_editor_frame_fit()
			: fitMode === 'fit-blur'
				? m.video_editor_frame_fit_blur()
				: fitMode === 'fill'
					? m.video_editor_frame_fill()
					: width !== null && height !== null
						? `${Math.round(width)} × ${Math.round(height)}`
						: m.video_editor_property_mixed()
	);
</script>

{#snippet axis(
	property: 'x' | 'y' | 'width' | 'height',
	prefix: string,
	label: string,
	value: number | null
)}
	{@const gesture = gestures[property]}
	<ScrubField
		boxed
		{prefix}
		disabled={locked}
		ariaLabel={label}
		{value}
		placeholder={m.video_editor_property_mixed()}
		min={property === 'width' || property === 'height' ? 1 : undefined}
		max={property === 'width' || property === 'height' ? 7680 : undefined}
		step={1}
		precision={0}
		suffix="px"
		onbegin={gesture.onbegin}
		onValueChange={gesture.oninput}
		onValueCommit={gesture.oncommit}
		onValueCancel={gesture.oncancel}
	/>
{/snippet}

<Section id="inspector.frame" label={m.video_editor_frame()} {summary} {defaultOpen}>
	<div class="flex flex-col px-2.5" data-testid="clip-transform-section">
		{#if fitsMedia}
			<SegmentedRow
				label={m.video_editor_frame_scale_mode()}
				value={fitMode}
				disabled={locked}
				options={[
					{ value: 'fit', label: m.video_editor_frame_fit() },
					{ value: 'fill', label: m.video_editor_frame_fill() },
					{ value: 'fit-blur', label: m.video_editor_frame_fit_blur() }
				]}
				onchange={setFit}
			/>
		{/if}
		<ControlRow
			label={m.video_editor_property_position()}
			fieldsMinWidth="8.5rem"
			disabled={locked}
			modified={x !== 0 || y !== 0}
			resetLabel={m.video_editor_property_reset_position()}
			onreset={() => apply('RESET_CLIP_POSITION', () => ({ x: 0, y: 0 }))}
		>
			{@render axis('x', 'X', m.video_editor_position_x(), x)}
			{@render axis('y', 'Y', m.video_editor_position_y(), y)}
			{#snippet keyframe()}
				<PropertyKeyframeButton
					{items}
					property={['x', 'y']}
					label={m.video_editor_property_position()}
					{onedit}
				/>
			{/snippet}
		</ControlRow>
		<ControlRow
			label={m.video_editor_property_size()}
			fieldsMinWidth="10rem"
			disabled={locked}
			modified={items.some((item) => {
				const natural = naturalSize(item);
				return (
					Math.abs(valueOf(item, 'width') - natural.width) >= 0.5 ||
					Math.abs(valueOf(item, 'height') - natural.height) >= 0.5
				);
			})}
			resetLabel={m.video_editor_property_reset_size()}
			onreset={() => apply('RESET_CLIP_SIZE', naturalSize)}
		>
			{@render axis('width', 'W', m.video_editor_property_width(), width)}
			{@render axis('height', 'H', m.video_editor_property_height(), height)}
			<Tip label={aspectLabel}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						disabled={locked}
						class="grid size-[22px] shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] aria-pressed:text-[var(--video-editor-text)] [@media(pointer:coarse)]:size-11"
						aria-label={aspectLabel}
						aria-pressed={aspectLocked}
						onclick={toggleAspectLock}
					>
						<ThemeIcon role={aspectLocked ? 'link' : 'unlink'} class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			{#snippet keyframe()}
				<PropertyKeyframeButton
					{items}
					property={['width', 'height']}
					label={m.video_editor_property_size()}
					{onedit}
				/>
			{/snippet}
		</ControlRow>
		<NumberControl
			label={m.video_editor_rotation()}
			disabled={locked}
			value={rotation}
			defaultValue={0}
			min={-180}
			max={180}
			step={1}
			unit="°"
			resetLabel={m.video_editor_property_reset_rotation()}
			{...gestures.rotation}
		>
			{#snippet keyframe()}
				<PropertyKeyframeButton
					{items}
					property="rotation"
					label={m.video_editor_rotation()}
					{onedit}
				/>
			{/snippet}
		</NumberControl>
	</div>
</Section>
