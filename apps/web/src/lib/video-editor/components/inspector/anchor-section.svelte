<!-- Advanced transform: anchor point and flips. -->
<script lang="ts">
	import { ControlRow, ScrubField, Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import {
		animatedPropertyGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { setAnimatedProperties } from '#lib/video-editor/timeline/actions/keyframes.ts';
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
	const resolved = $derived(resolveInActiveSequence(items));

	function box(item: TimelineItem) {
		const transform = (resolved.get(item.id) ?? item).transform;
		const width = transform?.width ?? item.sourceWidth ?? sequenceStore.activeWidth;
		const height = transform?.height ?? item.sourceHeight ?? sequenceStore.activeHeight;
		return {
			width,
			height,
			anchorX: transform?.anchorX ?? width / 2,
			anchorY: transform?.anchorY ?? height / 2
		};
	}

	const anchorX = $derived(sharedNumber(items, (item) => box(item).anchorX, 0.1));
	const anchorY = $derived(sharedNumber(items, (item) => box(item).anchorY, 0.1));
	const centered = $derived(
		items.every((item) => {
			const value = box(item);
			return (
				Math.abs(value.anchorX - value.width / 2) < 0.5 &&
				Math.abs(value.anchorY - value.height / 2) < 0.5
			);
		})
	);

	const targets = { items: () => items, onedit: () => onedit() };
	const gestures = {
		anchorX: animatedPropertyGesture(targets, (value) => ({ anchorX: value })),
		anchorY: animatedPropertyGesture(targets, (value) => ({ anchorY: value }))
	};

	function resetAnchor(): void {
		if (locked) return;
		let changed = false;
		executeAtomic('RESET_CLIP_ANCHOR', () => {
			for (const item of items) {
				const value = box(item);
				changed =
					setAnimatedProperties(
						item.id,
						timelineStore.currentFrame,
						{ anchorX: value.width / 2, anchorY: value.height / 2 },
						() => autoKeyframeStore.recording
					) || changed;
			}
		});
		if (changed) onedit();
	}

	function toggleFlip(property: 'flipHorizontal' | 'flipVertical'): void {
		if (locked) return;
		const enabled = items.every((item) => item.transform?.[property] === true);
		executeAtomic('FLIP_CLIPS', () =>
			timelineStore._updateItems(
				items.map((item) => ({
					id: item.id,
					patch: { transform: { ...item.transform, [property]: !enabled } }
				}))
			)
		);
		onedit();
	}

	const flips = [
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
	] as const;
	const flipped = $derived(
		items.some((item) => item.transform?.flipHorizontal || item.transform?.flipVertical)
	);
</script>

<Section
	id="inspector.anchor"
	label={m.video_editor_anchor_and_flip()}
	summary={!centered || flipped ? m.video_editor_modified() : undefined}
	{defaultOpen}
>
	<div class="flex flex-col px-2.5">
		<ControlRow
			label={m.video_editor_property_anchor()}
			fieldsMinWidth="8.5rem"
			disabled={locked}
			modified={!centered}
			resetLabel={m.video_editor_property_reset_anchor()}
			onreset={resetAnchor}
		>
			{#each [{ property: 'anchorX', prefix: 'X', label: m.video_editor_property_anchor_x(), value: anchorX }, { property: 'anchorY', prefix: 'Y', label: m.video_editor_property_anchor_y(), value: anchorY }] as const as field (field.property)}
				{@const gesture = gestures[field.property]}
				<ScrubField
					boxed
					prefix={field.prefix}
					disabled={locked}
					ariaLabel={field.label}
					value={field.value}
					placeholder={m.video_editor_property_mixed()}
					step={1}
					precision={0}
					suffix="px"
					onbegin={gesture.onbegin}
					onValueChange={gesture.oninput}
					onValueCommit={gesture.oncommit}
					onValueCancel={gesture.oncancel}
				/>
			{/each}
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
				<Tip label={flip.label}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							disabled={locked}
							class="grid h-[var(--editor-22,22px)] flex-1 place-items-center rounded-[var(--editor-radius,5px)] border border-[var(--video-editor-border)] text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)] [@media(pointer:coarse)]:h-11"
							aria-pressed={items.every((item) => item.transform?.[flip.property] === true)}
							aria-label={flip.label}
							onclick={() => toggleFlip(flip.property)}
						>
							<ProtectedIcon icon={flip.icon} class="size-3.5" />
						</button>
					{/snippet}
				</Tip>
			{/each}
		</ControlRow>
	</div>
</Section>
