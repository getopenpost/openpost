<!--
	Export range: the whole timeline, the In/Out marks or the selected clips.
	In, Out and Duration show only for part of the timeline.
	Adapted from FreeCut (MIT), src/features/export/components/export-range-summary.tsx.
-->
<script lang="ts" module>
	export type ExportRangeMode = 'all' | 'inout' | 'selection';
</script>

<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { formatTimecode } from './export-reasons';

	let {
		mode,
		hasInOut,
		hasSelection,
		range,
		fps,
		onchange
	}: {
		mode: ExportRangeMode;
		hasInOut: boolean;
		hasSelection: boolean;
		range: { startFrame: number; endFrame: number };
		fps: number;
		onchange: (mode: ExportRangeMode) => void;
	} = $props();

	const options = $derived([
		{ value: 'all' as const, label: m.video_editor_export_range_all() },
		{
			value: 'inout' as const,
			label: m.video_editor_export_range_inout(),
			disabled: !hasInOut,
			title: hasInOut ? undefined : m.video_editor_export_range_inout_hint()
		},
		{
			value: 'selection' as const,
			label: m.video_editor_export_range_selection(),
			disabled: !hasSelection,
			title: hasSelection ? undefined : m.video_editor_command_reason_select_clip()
		}
	]);
</script>

<section class="space-y-2" aria-labelledby="export-range-label">
	<div class="flex items-center justify-between gap-2">
		<h3 id="export-range-label" class="text-xs font-medium text-[var(--video-editor-text)]">
			{m.video_editor_export_range_label()}
		</h3>
	</div>
	<SegmentedControl label={m.video_editor_export_range_label()} value={mode} {options} {onchange} />
	{#if mode !== 'all'}
		<dl class="grid grid-cols-3 gap-2 text-xs">
			<div>
				<dt class="text-[var(--video-editor-muted)]">{m.video_editor_export_range_in()}</dt>
				<dd class="mt-0.5 font-mono tabular-nums">{formatTimecode(range.startFrame, fps)}</dd>
			</div>
			<div>
				<dt class="text-[var(--video-editor-muted)]">{m.video_editor_export_range_out()}</dt>
				<dd class="mt-0.5 font-mono tabular-nums">{formatTimecode(range.endFrame, fps)}</dd>
			</div>
			<div>
				<dt class="text-[var(--video-editor-muted)]">{m.common_duration()}</dt>
				<dd class="mt-0.5 font-mono tabular-nums">
					{formatTimecode(Math.max(0, range.endFrame - range.startFrame), fps)}
				</dd>
			</div>
		</dl>
	{/if}
</section>
