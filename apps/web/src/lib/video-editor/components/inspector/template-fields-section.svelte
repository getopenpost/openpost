<!--
	The open nested sequence's template fields: the layer properties each of
	its instances can override. Fields are added from a layer's ⋯ menu or the
	Text section's Template field switch; here they are renamed, selected or removed.
-->
<script lang="ts">
	import { HintButton, Section } from '#lib/components/editor-density/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import type { CompositionControlDefinition } from '#lib/video-editor/project/types.ts';
	import {
		removeCompositionControl,
		renameCompositionControl
	} from '#lib/video-editor/sequences/composition-control-actions.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { templateFieldPropertyLabel } from './template-field-labels';

	let { onedit }: { onedit: () => void } = $props();

	const sequence = $derived(sequenceStore.activeSequence);
	const fields = $derived(sequence?.compositionControls?.controls ?? []);

	function rename(field: CompositionControlDefinition, input: HTMLInputElement): void {
		if (sequence && renameCompositionControl(sequence.id, field.id, input.value)) onedit();
		else input.value = field.name;
	}

	function remove(field: CompositionControlDefinition): void {
		if (sequence && removeCompositionControl(sequence.id, field.id)) onedit();
	}
</script>

{#if sequence}
	<Section
		id="inspector.template-fields"
		label={m.video_editor_template_fields()}
		summary={fields.length > 0 ? String(fields.length) : undefined}
	>
		{#snippet actions()}
			<HintButton
				label={m.video_editor_template_fields()}
				hint={m.video_editor_template_fields_hint()}
			/>
		{/snippet}
		<div class="flex flex-col gap-1 px-2.5 pb-2" data-template-fields>
			{#each fields as field (field.id)}
				{@const layer = timelineStore.itemById.get(field.targetItemId)}
				<div class="flex min-w-0 items-center gap-1.5">
					<div class="min-w-0 flex-1">
						<Input
							class="h-[var(--editor-22,22px)] w-full min-w-0 rounded bg-[var(--video-editor-field)] px-1.5 text-xs text-[var(--video-editor-field-text)] md:text-xs"
							value={field.name}
							maxlength={120}
							aria-label={m.video_editor_template_field_rename({ name: field.name })}
							onchange={(event) => rename(field, event.currentTarget)}
						/>
						<button
							type="button"
							class="mt-0.5 block max-w-full truncate text-start text-xs text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							disabled={!layer}
							onclick={() => editorSelection.selectItem(field.targetItemId)}
						>
							{m.video_editor_template_field_source({
								layer: layer?.label ?? field.targetItemId,
								property: templateFieldPropertyLabel(
									field.property,
									field.spanIndex === undefined
										? undefined
										: {
												index: field.spanIndex,
												count: layer?.textSpans?.length ?? field.spanIndex + 1
											}
								)
							})}
						</button>
					</div>
					<Tip label={m.video_editor_template_field_remove({ name: field.name })}>
						{#snippet trigger(props)}
							<button
								{...props}
								type="button"
								class="grid size-[22px] shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
								aria-label={m.video_editor_template_field_remove({ name: field.name })}
								onclick={() => remove(field)}
							>
								<ThemeIcon role="close" class="size-3.5" />
							</button>
						{/snippet}
					</Tip>
				</div>
			{:else}
				<p class="py-1 text-xs leading-relaxed text-[var(--video-editor-muted)]">
					{m.video_editor_template_fields_empty()}
				</p>
			{/each}
		</div>
	</Section>
{/if}
