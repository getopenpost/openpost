<script lang="ts">
	import { resizeReusableBlock } from '../sequences/reusable-block';
	import { showToast } from '$lib/toast';
	import { Button } from '$lib/components/ui/button';
	import {
		ColorRow,
		ControlRow,
		HintButton,
		NumberControl,
		Section
	} from '$lib/components/editor-density';
	import { Input } from '$lib/components/ui/input';
	import { m } from '$lib/paraglide/messages';
	import type { CompositionControlDefinition, TimelineItem } from '$lib/video-editor/project/types';
	import { getCompositionControlSourceValue } from '$lib/video-editor/sequences/composition-controls';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import { updateItemProperties } from '$lib/video-editor/timeline/actions/items';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';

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

	function sourceValue(control: CompositionControlDefinition): string {
		return getCompositionControlSourceValue(composition?.items ?? [], control);
	}

	function value(control: CompositionControlDefinition): string {
		return activeItem.compositionControlOverrides?.[control.id] ?? sourceValue(control);
	}

	function isOverridden(control: CompositionControlDefinition): boolean {
		return Object.hasOwn(activeItem.compositionControlOverrides ?? {}, control.id);
	}

	function setValue(control: CompositionControlDefinition, nextValue: string): void {
		const overrides = { ...(activeItem.compositionControlOverrides ?? {}) };
		if (nextValue === sourceValue(control)) delete overrides[control.id];
		else overrides[control.id] = nextValue;
		if (
			updateItemProperties(
				activeItem.id,
				{
					compositionControlOverrides: Object.keys(overrides).length > 0 ? overrides : undefined
				},
				'UPDATE_COMPOSITION_CONTROL_OVERRIDE'
			)
		)
			onedit();
	}

	function resetAll(): void {
		if (!activeItem.compositionControlOverrides) return;
		updateItemProperties(
			activeItem.id,
			{ compositionControlOverrides: undefined },
			'RESET_COMPOSITION_CONTROL_OVERRIDES'
		);
		onedit();
	}
</script>

{#if activeItem.type === 'composition' && (controls.length > 0 || composition?.reusableHold)}
	<Section
		id="inspector.composition"
		label={m.video_editor_motion_overrides_title()}
		summary={activeItem.compositionControlOverrides ? m.video_editor_modified() : undefined}
		{defaultOpen}
	>
		{#snippet actions()}
			<HintButton
				label={m.video_editor_motion_overrides_hint()}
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
			{#each controls as control (control.id)}
				{#if control.kind === 'text'}
					<ControlRow
						label={control.name}
						modified={isOverridden(control)}
						resetLabel={m.video_editor_motion_override_reset({ name: control.name })}
						onreset={() => setValue(control, sourceValue(control))}
					>
						<Input
							class="h-[var(--editor-22,22px)] w-full min-w-0 rounded bg-[var(--video-editor-field)] px-1.5 text-xs text-[var(--video-editor-field-text)]"
							aria-label={control.name}
							value={value(control)}
							onchange={(event) => setValue(control, event.currentTarget.value)}
						/>
					</ControlRow>
				{:else}
					<ColorRow
						label={control.name}
						value={value(control)}
						defaultValue={sourceValue(control)}
						oncommit={(next) => setValue(control, next)}
					/>
				{/if}
			{/each}
			{#if activeItem.compositionControlOverrides}
				<Button
					type="button"
					class="self-start text-xs"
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
