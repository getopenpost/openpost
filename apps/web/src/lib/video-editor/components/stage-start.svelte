<!--
	What the frame shows while nothing is on the timeline: the way to put the
	first clip there, then how far it has come.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { mediaTaskStageLabel } from '#lib/video-editor/media/media-task-labels.ts';
	import { mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import ProgressBar from './progress-bar.svelte';

	const shell = getEditorShell();

	const importing = $derived(mediaTasks.list.find((task) => task.kind === 'import'));
	/** Clips already in Media, which only need a place on the timeline. */
	const waiting = $derived(
		mediaPool.mediaList.filter(
			(media) =>
				mediaPool.entry(media.id)?.status === 'ready' &&
				media.tags.some((tag) => tag === 'video' || tag === 'image' || tag === 'audio')
		)
	);

	function placeWaiting(): void {
		shell.imports.placeInOrder(waiting);
		shell.run('timeline.zoomToFit');
	}
</script>

<div
	class="@container flex size-full flex-col items-center justify-center gap-3 overflow-hidden bg-[var(--video-editor-panel)] p-3 text-center text-[var(--video-editor-text)]"
	data-stage-start
>
	{#if importing}
		<p class="max-w-full truncate text-sm font-medium" dir="auto">{importing.label}</p>
		<ProgressBar
			value={importing.progress ?? 0}
			label={importing.label}
			class="h-1 w-48 max-w-full overflow-hidden rounded-full"
		/>
		<p class="text-xs text-[var(--video-editor-muted)]" role="status">
			{mediaTaskStageLabel(importing)}
		</p>
	{:else}
		<div class="space-y-1">
			<h2 class="text-base font-semibold text-balance">{m.video_editor_stage_start()}</h2>
			<p class="text-xs text-[var(--video-editor-muted)] [@media(pointer:coarse)]:hidden">
				{m.video_editor_stage_start_drop()}
			</p>
		</div>
		<div class="flex flex-col items-center gap-2 @xs:flex-row">
			{#if waiting.length > 0}
				<Button onclick={placeWaiting}>
					<ThemeIcon role="add" />
					{m.video_editor_media_place()}
				</Button>
			{/if}
			<Button
				variant={waiting.length > 0 ? 'outline' : 'default'}
				onclick={() => shell.run('media.import', { place: true })}
			>
				<ThemeIcon role="upload" />
				{m.video_editor_quick_trim_choose_files()}
			</Button>
			{#if waiting.length === 0}
				<Button variant="outline" onclick={() => shell.run('media.record')}>
					<ProtectedIcon icon="editor-record" />
					{m.video_editor_record()}
				</Button>
			{/if}
		</div>
	{/if}
</div>
