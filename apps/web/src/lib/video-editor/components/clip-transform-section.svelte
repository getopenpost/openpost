<script lang="ts">
	import { sequenceStore } from '../sequences/sequence-store.svelte';
	import PropertyKeyframeButton from './property-keyframe-button.svelte';
	import {
		ControlRow,
		NumberControl,
		ScrubField,
		Section,
		SelectRow
	} from '$lib/components/editor-density';
	import { ThemeIcon, ProtectedIcon } from '$lib/themes/icons';
	import { m } from '$lib/paraglide/messages';
	import { mediaPool } from '$lib/video-editor/media/pool.svelte';
	import type { KeyframeProperty, TimelineItem } from '$lib/video-editor/project/types';
	import { ALL_BLEND_MODES, type BlendMode } from '$lib/video-editor/effects/gpu/blend-modes';
	import { getBlendModeOptions } from '$lib/video-editor/effects/gpu/blend-mode-options';
	import { resolveAnimatedItemLocalAt } from '$lib/video-editor/timeline/animated-properties';
	import {
		setAnimatedProperties,
		updateAnimatedPropertiesLive
	} from '$lib/video-editor/timeline/actions/keyframes';
	import { updateItemProperties } from '$lib/video-editor/timeline/actions/items';
	import { createPropertyGesture } from '$lib/video-editor/timeline/actions/property-gesture';
	import { executeAtomic } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import { autoKeyframeStore } from '$lib/video-editor/timeline/stores/auto-keyframe-store.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';

	let {
		itemId,
		itemIds = [],
		onedit
	}: { itemId: string; itemIds?: string[]; onedit: () => void } = $props();

	const items = $derived.by(() => {
		const selectedIds = itemIds.length > 0 ? itemIds : [itemId];
		return [...new Set(selectedIds)]
			.map((id) => timelineStore.itemById.get(id))
			.filter(
				(candidate): candidate is TimelineItem =>
					candidate !== undefined && candidate.type !== 'audio' && candidate.type !== 'adjustment'
			);
	});
	const locked = $derived(
		items.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
	);
	const selectedIds = $derived(items.map((item) => item.id));
	const blendOptions = $derived(getBlendModeOptions());
	// Resolve each selected item once per change (parked playhead), not once per field.
	const resolvedById = $derived(
		new Map(
			items.map((item) => [
				item.id,
				resolveAnimatedItemLocalAt(item, timelineStore.currentFrame, {
					fps: timelineStore.fps,
					frameWidth: sequenceStore.activeWidth,
					frameHeight: sequenceStore.activeHeight,
					items: timelineStore.items
				})
			])
		)
	);

	function valueFor(item: TimelineItem, property: KeyframeProperty): number {
		const frameWidth = sequenceStore.activeWidth;
		const frameHeight = sequenceStore.activeHeight;
		const resolved =
			resolvedById.get(item.id) ??
			resolveAnimatedItemLocalAt(item, timelineStore.currentFrame, {
				fps: timelineStore.fps,
				frameWidth,
				frameHeight,
				items: timelineStore.items
			});
		switch (property) {
			case 'x':
			case 'y':
			case 'rotation':
			case 'cornerRadius':
				return resolved.transform?.[property] ?? 0;
			case 'width':
				return resolved.transform?.width ?? item.sourceWidth ?? frameWidth;
			case 'height':
				return resolved.transform?.height ?? item.sourceHeight ?? frameHeight;
			case 'anchorX':
				return (
					resolved.transform?.anchorX ??
					(resolved.transform?.width ?? item.sourceWidth ?? frameWidth) / 2
				);
			case 'anchorY':
				return (
					resolved.transform?.anchorY ??
					(resolved.transform?.height ?? item.sourceHeight ?? frameHeight) / 2
				);
			case 'opacity':
				return resolved.transform?.opacity ?? 1;
			default:
				return 0;
		}
	}

	function mixedValue(property: KeyframeProperty): number | null {
		if (items.length === 0) return null;
		const values = items.map((item) => valueFor(item, property));
		const first = values[0] ?? 0;
		return values.every((value) => Math.abs(value - first) < 0.1) ? first : null;
	}

	function itemAspectLocked(item: TimelineItem): boolean {
		return item.transform?.aspectRatioLocked ?? item.type !== 'text';
	}

	function aspectLocked(): boolean {
		return items.length > 0 && items.every(itemAspectLocked);
	}

	function valuesFor(property: KeyframeProperty, value: number) {
		if (property !== 'width' && property !== 'height') {
			return { [property]: value };
		}
		const width = mixedValue('width');
		const height = mixedValue('height');
		if (!aspectLocked() || width === null || height === null || height <= 0) {
			return { [property]: value };
		}
		const ratio = width / height;
		return property === 'width'
			? { width: value, height: Math.max(1, Math.round(value / ratio)) }
			: { width: Math.max(1, Math.round(value * ratio)), height: value };
	}

	/** One undo entry and one autosave per drag, typed value or step. */
	function propertyGesture(property: KeyframeProperty) {
		return createPropertyGesture({
			enabled: () => !locked && items.length > 0,
			command: () => ({
				type: 'SET_ANIMATED_PROPERTIES',
				payload: { ids: selectedIds, properties: Object.keys(valuesFor(property, 1)) }
			}),
			write: (value) => {
				const values = valuesFor(property, value);
				for (const item of items) {
					updateAnimatedPropertiesLive(item.id, timelineStore.currentFrame, values, (key) =>
						autoKeyframeStore.isEnabled(item.id, key)
					);
				}
			},
			onedit: () => onedit()
		});
	}

	const gestures = {
		x: propertyGesture('x'),
		y: propertyGesture('y'),
		width: propertyGesture('width'),
		height: propertyGesture('height'),
		rotation: propertyGesture('rotation'),
		anchorX: propertyGesture('anchorX'),
		anchorY: propertyGesture('anchorY'),
		opacity: propertyGesture('opacity'),
		cornerRadius: propertyGesture('cornerRadius')
	} satisfies Partial<Record<KeyframeProperty, ReturnType<typeof propertyGesture>>>;

	function reset(
		valuesForItem: (item: TimelineItem) => Partial<Record<KeyframeProperty, number>>
	): void {
		if (locked) return;
		let changed = false;
		executeAtomic('RESET_CLIP_TRANSFORM', () => {
			for (const item of items) {
				changed =
					setAnimatedProperties(
						item.id,
						timelineStore.currentFrame,
						valuesForItem(item),
						(property) => autoKeyframeStore.isEnabled(item.id, property)
					) || changed;
			}
		});
		if (changed) onedit();
	}

	function naturalSize(item: TimelineItem) {
		if (item.type === 'shape' || item.type === 'text') {
			const size = Math.min(valueFor(item, 'width'), valueFor(item, 'height'));
			return { width: size, height: size };
		}
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		return {
			width: item.sourceWidth ?? media?.width ?? sequenceStore.activeWidth,
			height: item.sourceHeight ?? media?.height ?? sequenceStore.activeHeight
		};
	}

	function differs(property: KeyframeProperty, target: (item: TimelineItem) => number): boolean {
		return items.some((item) => Math.abs(valueFor(item, property) - target(item)) >= 0.5);
	}

	const positionModified = $derived(differs('x', () => 0) || differs('y', () => 0));
	const sizeModified = $derived(
		differs('width', (item) => naturalSize(item).width) ||
			differs('height', (item) => naturalSize(item).height)
	);
	const anchorModified = $derived(
		differs('anchorX', (item) => valueFor(item, 'width') / 2) ||
			differs('anchorY', (item) => valueFor(item, 'height') / 2)
	);

	function toggleAspectLock(): void {
		if (locked) return;
		const nextAspectLocked = !aspectLocked();
		executeAtomic('SET_CLIP_ASPECT_LOCK', () => {
			for (const item of items) {
				updateItemProperties(
					item.id,
					{ transform: { ...item.transform, aspectRatioLocked: nextAspectLocked } },
					'SET_CLIP_ASPECT_LOCK'
				);
			}
		});
		onedit();
	}

	function toggleFlip(property: 'flipHorizontal' | 'flipVertical'): void {
		if (locked) return;
		const enabled = items.every((item) => item.transform?.[property] === true);
		executeAtomic('FLIP_CLIPS', () => {
			for (const item of items) {
				updateItemProperties(
					item.id,
					{ transform: { ...item.transform, [property]: !enabled } },
					'FLIP_CLIPS'
				);
			}
		});
		onedit();
	}

	function mixedBlendMode(): BlendMode | null {
		if (items.length === 0) return 'normal';
		const first = items[0]?.blendMode ?? 'normal';
		return items.every((item) => (item.blendMode ?? 'normal') === first) ? first : null;
	}

	function hasShapeMask(): boolean {
		return items.some((item) => item.type === 'shape' && item.isMask === true);
	}

	function setBlendMode(value: string): void {
		const mode = ALL_BLEND_MODES.find((candidate) => candidate === value);
		if (locked || !mode || hasShapeMask()) return;
		let changed = false;
		executeAtomic('SET_ITEM_BLEND_MODE', () => {
			for (const item of items) {
				if ((item.blendMode ?? 'normal') === mode) continue;
				changed = true;
				updateItemProperties(item.id, { blendMode: mode }, 'SET_ITEM_BLEND_MODE');
			}
		});
		if (changed) onedit();
	}

	const flips = $derived([
		{
			property: 'flipHorizontal',
			icon: 'editor-flip-horizontal',
			label: m.video_editor_property_flip_x()
		},
		{
			property: 'flipVertical',
			icon: 'editor-flip-vertical',
			label: m.video_editor_property_flip_y()
		}
	] as const);

	const appearanceSummary = $derived(
		items.some(
			(item) =>
				(item.transform?.opacity ?? 1) !== 1 ||
				(item.blendMode ?? 'normal') !== 'normal' ||
				item.transform?.cornerRadius ||
				item.keyframes?.opacity?.frames.length ||
				item.keyframes?.cornerRadius?.frames.length
		)
			? m.video_editor_modified()
			: undefined
	);
</script>

{#snippet axisField(
	property: 'x' | 'y' | 'width' | 'height' | 'anchorX' | 'anchorY',
	prefix: string,
	ariaLabel: string,
	min?: number,
	max?: number
)}
	{@const gesture = gestures[property]}
	<ScrubField
		boxed
		{prefix}
		disabled={locked}
		{ariaLabel}
		value={mixedValue(property)}
		placeholder={m.video_editor_property_mixed()}
		{min}
		{max}
		step={1}
		precision={0}
		onbegin={gesture.onbegin}
		onValueChange={gesture.oninput}
		onValueCommit={gesture.oncommit}
		onValueCancel={gesture.oncancel}
	/>
{/snippet}

{#snippet aspectButton()}
	<button
		type="button"
		disabled={locked}
		class:active={aspectLocked()}
		class="grid size-[22px] shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:text-[var(--video-editor-primary)] [@media(pointer:coarse)]:size-11"
		aria-label={aspectLocked()
			? m.video_editor_property_unlock_aspect()
			: m.video_editor_property_lock_aspect()}
		title={aspectLocked()
			? m.video_editor_property_unlock_aspect()
			: m.video_editor_property_lock_aspect()}
		aria-pressed={aspectLocked()}
		onclick={toggleAspectLock}
	>
		{#if aspectLocked()}<ThemeIcon role="link" class="size-3.5" />{:else}<ThemeIcon
				role="unlink"
				class="size-3.5"
			/>{/if}
	</button>
{/snippet}

<div class="flex flex-col" data-testid="clip-transform-panel">
	<Section id="inspector.transform" label={m.video_editor_property_transform()}>
		<div class="flex flex-col px-2.5" data-testid="clip-transform-section">
			<ControlRow
				label={m.video_editor_property_position()}
				disabled={locked}
				modified={positionModified}
				resetLabel={m.video_editor_property_reset_position()}
				onreset={() => reset(() => ({ x: 0, y: 0 }))}
			>
				{@render axisField('x', 'X', m.video_editor_position_x())}
				{@render axisField('y', 'Y', m.video_editor_position_y())}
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
				disabled={locked}
				modified={sizeModified}
				resetLabel={m.video_editor_property_reset_size()}
				onreset={() => reset(naturalSize)}
			>
				{@render axisField('width', 'W', m.video_editor_property_width(), 1, 7680)}
				{@render axisField('height', 'H', m.video_editor_property_height(), 1, 7680)}
				{@render aspectButton()}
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
				value={mixedValue('rotation')}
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
			<ControlRow
				label={m.video_editor_property_anchor()}
				disabled={locked}
				modified={anchorModified}
				resetLabel={m.video_editor_property_reset_anchor()}
				onreset={() =>
					reset((item) => ({
						anchorX: valueFor(item, 'width') / 2,
						anchorY: valueFor(item, 'height') / 2
					}))}
			>
				{@render axisField('anchorX', 'X', m.video_editor_property_anchor_x())}
				{@render axisField('anchorY', 'Y', m.video_editor_property_anchor_y())}
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property={['anchorX', 'anchorY']}
						label={m.video_editor_property_anchor()}
						{onedit}
					/>
				{/snippet}
			</ControlRow>
			<ControlRow label={m.video_editor_property_flip()} disabled={locked}>
				{#each flips as flip (flip.property)}
					<button
						type="button"
						disabled={locked}
						class="grid h-[var(--editor-22,22px)] flex-1 place-items-center rounded-[var(--editor-radius,5px)] border border-[var(--video-editor-border)] text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)] [@media(pointer:coarse)]:h-11"
						aria-pressed={items.every((item) => item.transform?.[flip.property] === true)}
						aria-label={flip.label}
						title={flip.label}
						onclick={() => toggleFlip(flip.property)}
					>
						<ProtectedIcon icon={flip.icon} class="size-3.5" />
					</button>
				{/each}
			</ControlRow>
		</div>
	</Section>

	<Section
		id="inspector.appearance"
		label={m.video_editor_property_appearance()}
		summary={appearanceSummary}
	>
		<div class="flex flex-col px-2.5">
			<NumberControl
				label={m.video_editor_clip_opacity()}
				disabled={locked}
				value={mixedValue('opacity')}
				defaultValue={1}
				min={0}
				max={1}
				step={0.01}
				displayScale={100}
				unit="%"
				resetLabel={m.video_editor_property_reset_opacity()}
				{...gestures.opacity}
			>
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property="opacity"
						label={m.video_editor_clip_opacity()}
						{onedit}
					/>
				{/snippet}
			</NumberControl>
			<SelectRow
				label={m.video_editor_blend_mode()}
				value={hasShapeMask() ? 'normal' : mixedBlendMode()}
				options={blendOptions}
				defaultValue="normal"
				disabled={locked || hasShapeMask()}
				onchange={setBlendMode}
			/>
			<NumberControl
				label={m.video_editor_property_radius()}
				disabled={locked}
				value={mixedValue('cornerRadius')}
				defaultValue={0}
				min={0}
				max={1000}
				step={1}
				unit="px"
				slider={false}
				resetLabel={m.video_editor_property_reset_radius()}
				{...gestures.cornerRadius}
			>
				{#snippet keyframe()}
					<PropertyKeyframeButton
						{items}
						property="cornerRadius"
						label={m.video_editor_property_radius()}
						{onedit}
					/>
				{/snippet}
			</NumberControl>
		</div>
	</Section>
</div>
