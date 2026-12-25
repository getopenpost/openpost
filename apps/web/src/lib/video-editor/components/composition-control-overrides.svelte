<!--
	Template fields on one instance of a nested sequence: each field shows the
	sequence's value until this instance overrides it. Overridden fields carry
	an accent dot and a reset arrow; "Reset all" clears every override.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { resizeReusableBlock } from '../sequences/reusable-block';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import {
		ColorRow,
		ControlRow,
		HintButton,
		NumberControl,
		Section,
		SelectRow
	} from '#lib/components/editor-density/index.ts';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import type {
		CompositionControlDefinition,
		TimelineItem
	} from '#lib/video-editor/project/types.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { getCompositionControlSourceValue } from '#lib/video-editor/sequences/composition-controls.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { liveTyping } from '#lib/video-editor/inspector/live-typing.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';

	let {
		item,
		defaultOpen = true,
		onedit
	}: { item: TimelineItem; defaultOpen?: boolean; onedit: () => void } = $props();
	const activeItem = $derived(timelineStore.itemById.get(item.id) ?? item);
	const composition = $derived(
		activeItem.compositionId
			? sequenceStore.compositionById.get(activeItem.compositionId)
			: undefined
	);
	const controls = $derived(composition?.compositionControls?.controls ?? []);
	const overrides = $derived(activeItem.compositionControlOverrides ?? {});
	const overriddenCount = $derived(
		controls.filter((control) => Object.hasOwn(overrides, control.id)).length
	);

	const pictures = $derived(
		mediaPool.mediaList
			.filter((media) => media.tags.includes('image'))
			.map((media) => ({ value: media.id, label: media.fileName }))
	);

	function sourceValue(control: CompositionControlDefinition): string {
		return getCompositionControlSourceValue(composition?.items ?? [], control);
	}

	function value(control: CompositionControlDefinition): string {
		return overrides[control.id] ?? sourceValue(control);
	}

	function isOverridden(control: CompositionControlDefinition): boolean {
		return Object.hasOwn(overrides, control.id);
	}

	function withValue(
		control: CompositionControlDefinition,
		nextValue: string,
		instance = activeItem
	): Pick<TimelineItem, 'compositionControlOverrides'> {
		const next = { ...instance.compositionControlOverrides };
		if (nextValue === sourceValue(control)) delete next[control.id];
		else next[control.id] = nextValue;
		return { compositionControlOverrides: Object.keys(next).length > 0 ? next : undefined };
	}

	function setValue(control: CompositionControlDefinition, nextValue: string): void {
		if (
			updateItemProperties(
				activeItem.id,
				withValue(control, nextValue),
				'UPDATE_COMPOSITION_CONTROL_OVERRIDE'
			)
		)
			onedit();
	}

	const typing = (control: CompositionControlDefinition) =>
		liveTyping({
			command: 'UPDATE_COMPOSITION_CONTROL_OVERRIDE',
			begin: () => {
				const { id, trackId } = activeItem;
				if (isTrackEffectivelyLocked(trackId, timelineStore.tracks)) return null;
				return (text) => {
					const instance = timelineStore.itemById.get(id);
					if (instance)
						timelineStore._updateItems([{ id, patch: withValue(control, text, instance) }]);
				};
			},
			onedit: () => onedit()
		});

	function resetAll(): void {
		if (
			updateItemProperties(
				activeItem.id,
				{ compositionControlOverrides: undefined },
				'RESET_COMPOSITION_CONTROL_OVERRIDES'
			)
		)
			onedit();
	}
</script>

{#if activeItem.type === 'composition' && (controls.length > 0 || composition?.reusableHold)}
	<Section
		id="inspector.composition"
		label={m.video_editor_template_fields()}
		summary={overriddenCount > 0
			? m.video_editor_template_fields_overridden({ count: overriddenCount })
			: undefined}
		{defaultOpen}
	>
		{#snippet actions()}
			<HintButton
				label={m.video_editor_template_fields()}
				hint={m.video_editor_motion_overrides_hint()}
			/>
		{/snippet}
		<div class="flex flex-col px-2.5">
			{#if composition?.reusableHold}
				<NumberControl
					label={m.video_editor_timer_length()}
					value={composition.durationInFrames / composition.fps}
					min={0.1}
					max={3600}
					slider={false}
					step={0.1}
					unit="s"
					oncommit={(seconds) => {
						if (resizeReusableBlock(activeItem.id, seconds)) onedit();
						else showToast(m.video_editor_repeat_blocked(), 'error');
					}}
				/>
			{/if}
			{#each controls as control (`${activeItem.id}:${control.id}`)}
				{#if control.kind === 'text'}
					<ControlRow
						label={control.name}
						modified={isOverridden(control)}
						overridden={isOverridden(control)}
						resetLabel={m.editor_control_reset({ name: control.name })}
						onreset={() => setValue(control, sourceValue(control))}
					>
						<Input
							class="h-[var(--editor-22,22px)] w-full min-w-0 rounded bg-[var(--video-editor-field)] px-1.5 text-xs text-[var(--video-editor-field-text)] md:text-xs"
							aria-label={control.name}
							value={value(control)}
							{@attach untrack(() => typing(control))}
						/>
					</ControlRow>
				{:else if control.kind === 'image'}
					<SelectRow
						label={control.name}
						value={value(control)}
						defaultValue={sourceValue(control)}
						options={pictures}
						onchange={(next) => setValue(control, next)}
					/>
				{:else}
					<ColorRow
						label={control.name}
						value={value(control)}
						defaultValue={sourceValue(control)}
						overridden={isOverridden(control)}
						oncommit={(next) => setValue(control, next)}
					/>
				{/if}
			{/each}
			{#if overriddenCount > 0}
				<Button
					type="button"
					class="my-1 self-start text-xs"
					size="xs"
					variant="ghost"
					onclick={resetAll}
				>
					{m.video_editor_motion_overrides_reset_all()}
				</Button>
			{/if}
		</div>
	</Section>
{/if}
