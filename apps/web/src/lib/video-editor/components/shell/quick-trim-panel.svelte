<!--
	Quick trim: the ranges kept from (or removed from) one source, in source
	time. The source monitor beside it marks In and Out; the timeline below is
	the result, and Export in the header copies it instantly. Every change runs
	a quickTrim.* command, so undo, autosave and agents behave as in the editor.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { editorCommands } from '$lib/video-editor/commands/registry';
	import { Button } from '$lib/components/ui/button';
	import SegmentedControl from '$lib/components/editor-density/segmented-control.svelte';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { getEditorShell } from '$lib/video-editor/shell/editor-shell.svelte';
	import { setCurrentFrame } from '$lib/video-editor/timeline/actions/items';
	import {
		complementRanges,
		formatRangeTime,
		isWholeSource,
		keptRanges,
		quickTrimMedia
	} from '$lib/video-editor/timeline/actions/quick-trim';

	const shell = getEditorShell();
	const { layout } = shell;

	const media = $derived(quickTrimMedia());
	const kept = $derived(media ? keptRanges(media.id) : []);
	const whole = $derived(media ? isWholeSource(kept, media.duration) : true);
	const removed = $derived(media ? complementRanges(kept, media.duration) : []);
	const keepMode = $derived(layout.quickTrimMode === 'keep');
	/** One listed range; only kept ranges sit on the timeline and can be jumped to. */
	interface TrimRow {
		key: string;
		start: number;
		end: number;
		from: number | null;
	}
	const rows = $derived.by((): TrimRow[] => {
		if (!keepMode) {
			return removed.map((range) => ({
				key: `${range.start}:${range.end}`,
				start: range.start,
				end: range.end,
				from: null
			}));
		}
		return whole ? [] : kept.map((range) => ({ ...range, key: range.itemId }));
	});
	const total = $derived(kept.reduce((sum, range) => sum + (range.end - range.start), 0));
	const markKeys = $derived(
		[keyboardShortcuts.bindings.MARK_IN, keyboardShortcuts.bindings.MARK_OUT]
			.map((binding) => (binding ? formatShortcutBinding(binding) : ''))
			.filter(Boolean)
			.join(' / ')
	);

	// Show the whole file on the timeline when Quick trim opens.
	onMount(() => {
		const frame = requestAnimationFrame(() => void editorCommands.invoke('timeline.zoomToFit'));
		return () => cancelAnimationFrame(frame);
	});

	function removeRow(row: { start: number; end: number }): void {
		void shell.run(keepMode ? 'quickTrim.removeRange' : 'quickTrim.keepRange', {
			start: row.start,
			end: row.end
		});
	}

	function seek(row: { from: number | null }): void {
		if (row.from === null) return;
		editorSession.pausePlayback();
		setCurrentFrame(row.from);
	}
</script>

<aside
	id="video-editor-quick-trim-panel"
	class="relative flex min-h-0 w-full min-w-0 flex-1 flex-col border-b border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] lg:col-start-1 lg:row-start-1 lg:h-auto lg:border-e lg:border-b-0 {layout.leftFullColumn
		? 'lg:row-span-2'
		: 'lg:row-span-1'}"
	aria-labelledby="video-editor-quick-trim-title"
	data-quick-trim-panel
>
	<header
		class="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--video-editor-border)] ps-3 pe-1.5"
	>
		<h2 id="video-editor-quick-trim-title" class="min-w-0 flex-1 truncate text-sm font-semibold">
			{m.video_editor_quick_trim_title()}
		</h2>
		<Button size="xs" variant="ghost" onclick={() => shell.run('quickTrim.exit')}>
			{m.video_editor_quick_trim_open_full()}
		</Button>
	</header>

	<div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
		{#if media}
			<p class="truncate text-xs text-[var(--video-editor-muted)]" dir="auto">
				{media.fileName} · {formatRangeTime(media.duration)}
			</p>
		{/if}
		<SegmentedControl
			label={m.video_editor_quick_trim_mode()}
			value={layout.quickTrimMode}
			options={[
				{ value: 'keep', label: m.video_editor_quick_trim_mode_keep() },
				{ value: 'remove', label: m.video_editor_quick_trim_mode_remove() }
			]}
			onchange={(value) => (layout.quickTrimMode = value)}
		/>
		<p class="text-xs text-[var(--video-editor-muted)]">
			{keepMode
				? m.video_editor_quick_trim_hint_keep({ keys: markKeys })
				: m.video_editor_quick_trim_hint_remove({ keys: markKeys })}
		</p>

		{#if rows.length === 0}
			<p
				class="rounded-lg border border-dashed border-[var(--video-editor-border)] px-3 py-4 text-center text-xs text-[var(--video-editor-muted)]"
			>
				{keepMode
					? m.video_editor_quick_trim_empty_keep()
					: m.video_editor_quick_trim_empty_remove()}
			</p>
		{:else}
			<ol
				class="space-y-1"
				aria-label={keepMode
					? m.video_editor_quick_trim_mode_keep()
					: m.video_editor_quick_trim_mode_remove()}
			>
				{#each rows as row, index (row.key)}
					<li
						class="flex h-8 items-center gap-2 rounded-md border border-[var(--video-editor-border)] ps-2 pe-1 text-xs"
						data-quick-trim-range
					>
						<span class="w-4 shrink-0 text-[var(--video-editor-muted)] tabular-nums"
							>{index + 1}</span
						>
						<button
							type="button"
							class="min-w-0 flex-1 truncate text-start tabular-nums focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-default"
							disabled={row.from === null}
							title={row.from === null ? undefined : m.video_editor_quick_trim_go_to()}
							onclick={() => seek(row)}
						>
							<bdi dir="ltr">{formatRangeTime(row.start)} – {formatRangeTime(row.end)}</bdi>
						</button>
						<span class="shrink-0 text-[var(--video-editor-muted)] tabular-nums">
							{m.video_editor_export_seconds({ value: (row.end - row.start).toFixed(1) })}
						</span>
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label={keepMode
								? m.video_editor_quick_trim_drop_keep({
										start: formatRangeTime(row.start),
										end: formatRangeTime(row.end)
									})
								: m.video_editor_quick_trim_drop_remove({
										start: formatRangeTime(row.start),
										end: formatRangeTime(row.end)
									})}
							title={keepMode
								? m.video_editor_quick_trim_drop_keep_short()
								: m.video_editor_quick_trim_drop_remove_short()}
							onclick={() => removeRow(row)}
						>
							<ThemeIcon role={keepMode ? 'close' : 'undo'} class="size-3.5" />
						</Button>
					</li>
				{/each}
			</ol>
		{/if}
	</div>

	<footer class="shrink-0 space-y-2 border-t border-[var(--video-editor-border)] p-3">
		<p class="flex items-center gap-1.5 text-xs text-[var(--video-editor-text)] tabular-nums">
			{m.video_editor_quick_trim_result({ time: formatRangeTime(total) })}
		</p>
		{#if editorSession.snapCutsToKeyframes}
			<p class="flex items-start gap-1.5 text-xs text-[var(--video-editor-muted)]">
				<ProtectedIcon icon="success" class="mt-px size-3.5 shrink-0 text-success-foreground" />
				{m.video_editor_quick_trim_instant_hint()}
			</p>
		{/if}
		<div class="flex items-center gap-2">
			<span class="min-w-0 flex-1 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_quick_trim_done()}
			</span>
			<Button size="sm" variant="outline" onclick={() => shell.run('project.export')}>
				{m.common_export()}
			</Button>
		</div>
	</footer>
</aside>
