<!--
	Nothing selected: what this sequence is, the one change people make here (its
	format) and, inside a nested sequence, its template fields.
-->
<script lang="ts">
	import { LazyPanel } from '$lib/components/editor-density';
	import { Button } from '$lib/components/ui/button';
	import { m } from '$lib/paraglide/messages';
	import { ThemeIcon } from '$lib/themes/icons';
	import { projectPresetName } from '$lib/video-editor/project/preset-label';
	import { PROJECT_PRESETS } from '$lib/video-editor/project/project-presets';
	import { sequenceStore } from '$lib/video-editor/sequences/sequence-store.svelte';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { getLocaleTag } from '$lib/i18n';

	let { onedit }: { onedit: () => void } = $props();

	let changingFormat = $state(false);
	const width = $derived(sequenceStore.activeWidth);
	const height = $derived(sequenceStore.activeHeight);
	const fps = $derived(timelineStore.fps);
	const preset = $derived(
		PROJECT_PRESETS.find((candidate) => candidate.width === width && candidate.height === height)
	);
	const clipCount = $derived(timelineStore.items.filter((item) => !item.sequenceColorGrade).length);
	const duration = $derived.by(() => {
		const seconds = Math.round(timelineStore.maxItemEndFrame / Math.max(1, fps));
		const minutes = Math.floor(seconds / 60);
		return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
	});
	const fpsLabel = $derived(
		new Intl.NumberFormat(getLocaleTag(), { maximumFractionDigits: 2 }).format(fps)
	);
</script>

{#if changingFormat}
	<div class="flex flex-col gap-2" data-inspector-format>
		<Button
			type="button"
			size="sm"
			variant="ghost"
			class="self-start text-xs"
			onclick={() => (changingFormat = false)}
		>
			<ThemeIcon role="chevron-left" class="size-3.5" />
			{m.video_editor_inspector_back_to_project()}
		</Button>
		<LazyPanel load={() => import('../project-canvas-panel.svelte')} rows={3}>
			{#snippet children({ default: ProjectCanvasPanel })}
				<ProjectCanvasPanel {onedit} />
			{/snippet}
		</LazyPanel>
	</div>
{:else}
	<section
		class="flex flex-col gap-3 rounded-md border border-[var(--video-editor-border)] p-3"
		aria-label={m.video_editor_inspector_project_summary()}
		data-inspector-empty
	>
		<h3 class="truncate text-sm font-medium text-[var(--video-editor-text)]">
			{preset ? projectPresetName(preset.id) : m.video_editor_project_preset_custom()}
		</h3>
		<dl class="grid grid-cols-3 gap-2 text-xs">
			<div class="min-w-0">
				<dt class="text-[var(--video-editor-muted)]">{m.video_editor_inspector_format()}</dt>
				<dd class="truncate text-[var(--video-editor-text)] tabular-nums">{width} × {height}</dd>
			</div>
			<div class="min-w-0">
				<dt class="text-[var(--video-editor-muted)]">{m.video_editor_inspector_frame_rate()}</dt>
				<dd class="truncate text-[var(--video-editor-text)] tabular-nums">{fpsLabel} fps</dd>
			</div>
			<div class="min-w-0">
				<dt class="text-[var(--video-editor-muted)]">{m.video_editor_inspector_length()}</dt>
				<dd class="truncate text-[var(--video-editor-text)] tabular-nums">{duration}</dd>
			</div>
		</dl>
		<p class="text-xs text-[var(--video-editor-muted)]">
			{clipCount === 0
				? m.video_editor_inspector_empty_hint()
				: m.video_editor_inspector_select_hint({ count: clipCount })}
		</p>
		<Button
			type="button"
			size="sm"
			variant="outline"
			class="self-start [@media(pointer:coarse)]:min-h-11"
			onclick={() => (changingFormat = true)}>{m.video_editor_inspector_change_format()}</Button
		>
	</section>
	{#if sequenceStore.activeSequenceId}
		<div class="-mx-2 mt-2">
			<LazyPanel load={() => import('./template-fields-section.svelte')} rows={3}>
				{#snippet children({ default: TemplateFieldsSection })}
					<TemplateFieldsSection {onedit} />
				{/snippet}
			</LazyPanel>
		</div>
	{/if}
{/if}
