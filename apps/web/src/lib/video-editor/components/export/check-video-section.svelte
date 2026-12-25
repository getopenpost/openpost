<!--
	Calm inline "Check video" section inside the existing Export menu popover.
	Runs `timeline.check` on demand, renders localized findings from structured
	values, lets the user click any finding to jump to that frame, and offers a
	direct "Fix" action when a safe fix command exists.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { editorCommands } from '../../commands/registry';
	import { runLiveTimelineCheck } from '../../commands/check-commands';
	import { editorSelection } from '../../editor-selection.svelte';
	import { setCurrentFrame } from '../../timeline/actions/items';
	import type {
		TimelineCheckFinding,
		TimelineCheckReport,
		TimelineCheckSkipped
	} from '../../timeline/check-timeline';
	import { loadTimelineTranscripts } from '../../transcript/timeline-transcript.svelte';

	let {
		autoRun = false
	}: {
		autoRun?: boolean;
	} = $props();

	let open = $state(false);
	let checking = $state(false);
	let fixingKey = $state('');
	let report = $state.raw<TimelineCheckReport | null>(null);

	function findingKey(finding: TimelineCheckFinding, index: number): string {
		return `${finding.check}:${finding.frame}:${finding.item_ids.join(',')}:${index}`;
	}

	function formatFinding(finding: TimelineCheckFinding): string {
		const d = finding.details;
		switch (d.kind) {
			case 'gaps':
				return m.video_editor_check_finding_gaps({
					seconds: d.seconds,
					frames: String(d.frames),
					track: d.track
				});
			case 'short_clips':
				return d.frames === 1
					? m.video_editor_check_finding_short_clip_one({
							label: d.label,
							minFrames: String(d.minFrames)
						})
					: m.video_editor_check_finding_short_clip({
							label: d.label,
							frames: String(d.frames),
							minFrames: String(d.minFrames)
						});
			case 'text_overlap_pair':
				return m.video_editor_check_finding_text_overlap({ upper: d.upper, lower: d.lower });
			case 'text_covered':
				return m.video_editor_check_finding_text_covered({ cover: d.cover, text: d.text });
			case 'text_safe_area':
				return m.video_editor_check_finding_text_safe_area({ label: d.label });
			case 'text_readability_text':
				return m.video_editor_check_finding_text_readability({
					label: d.label,
					cps: String(d.cps),
					maxCps: String(d.maxCps)
				});
			case 'text_readability_caption':
				return m.video_editor_check_finding_caption_readability({
					text: d.text,
					cps: String(d.cps),
					maxCps: String(d.maxCps)
				});
			case 'mid_word_cut_start':
				return m.video_editor_check_finding_mid_word_start({ label: d.label, word: d.word });
			case 'mid_word_cut_end':
				return m.video_editor_check_finding_mid_word_end({ label: d.label, word: d.word });
			case 'overlapping_speech':
				return m.video_editor_check_finding_overlapping_speech({
					first: d.first,
					second: d.second,
					seconds: d.seconds
				});
			case 'silent_stretches':
				return m.video_editor_check_finding_silent_stretch({ seconds: d.seconds });
			case 'volume_jumps':
				return m.video_editor_check_finding_volume_jump({
					deltaDb: d.deltaDb,
					first: d.first,
					second: d.second
				});
			case 'caption_sync_missing_clip':
				return m.video_editor_check_finding_caption_missing_clip({ label: d.label });
			case 'caption_sync_timing':
				return m.video_editor_check_finding_caption_timing({ label: d.label, clip: d.clip });
			case 'caption_sync_drift':
				return m.video_editor_check_finding_caption_drift({
					label: d.label,
					clip: d.clip,
					seconds: d.seconds
				});
			case 'past_source_end':
				return m.video_editor_check_finding_past_source_end({
					label: d.label,
					endSeconds: d.endSeconds,
					fileName: d.fileName,
					fileSeconds: d.fileSeconds
				});
			case 'missing_media':
				return m.video_editor_check_finding_missing_media({ label: d.label });
			case 'upscaled_media':
				return m.video_editor_check_finding_upscaled_media({
					label: d.label,
					width: String(d.width),
					height: String(d.height),
					percent: String(d.percent),
					maxPercent: String(d.maxPercent)
				});
			case 'black_frames_start_gap':
				return d.frames === 1
					? m.video_editor_check_finding_black_start_gap_one({ seconds: d.seconds })
					: m.video_editor_check_finding_black_start_gap({
							frames: String(d.frames),
							seconds: d.seconds
						});
			case 'black_frames_start':
				return m.video_editor_check_finding_black_start();
			case 'black_frames_end_tail':
				return d.frames === 1
					? m.video_editor_check_finding_black_end_tail_one({ seconds: d.seconds })
					: m.video_editor_check_finding_black_end_tail({
							frames: String(d.frames),
							seconds: d.seconds
						});
			case 'black_frames_end':
				return m.video_editor_check_finding_black_end();
		}
	}

	function formatSkippedLine(skipped: readonly TimelineCheckSkipped[]): string | null {
		if (skipped.length === 0) return null;
		const maxUntranscribed = Math.max(...skipped.map((entry) => entry.untranscribed_count));
		if (maxUntranscribed === 1) return m.video_editor_check_skipped_no_transcript_one();
		return m.video_editor_check_skipped_no_transcript({ count: String(maxUntranscribed) });
	}

	const skippedLine = $derived(report ? formatSkippedLine(report.skipped) : null);

	export async function runCheck(): Promise<void> {
		open = true;
		checking = true;
		try {
			await loadTimelineTranscripts();
			report = runLiveTimelineCheck();
		} finally {
			checking = false;
		}
	}

	function jumpToFinding(finding: TimelineCheckFinding): void {
		setCurrentFrame(finding.frame);
		if (finding.item_ids[0]) {
			editorSelection.selectItem(finding.item_ids[0]);
		}
	}

	async function applyFix(finding: TimelineCheckFinding, key: string): Promise<void> {
		if (!finding.fix || fixingKey) return;
		fixingKey = key;
		try {
			const result = await editorCommands.invoke(finding.fix.command, finding.fix.args);
			if (result.ok) {
				report = runLiveTimelineCheck();
			}
		} finally {
			fixingKey = '';
		}
	}

	$effect(() => {
		if (autoRun && !open) {
			void runCheck();
		}
	});
</script>

<div class="border-b border-[var(--video-editor-border)] px-3 py-2" data-check-video-section>
	<div class="flex items-center justify-between gap-2">
		<button
			type="button"
			class="flex min-h-8 flex-1 items-center text-start text-sm font-medium text-[var(--video-editor-text)] hover:text-[var(--video-editor-accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
			data-check-video-trigger
			onclick={() => void runCheck()}
		>
			{m.video_editor_check_video()}
		</button>
		{#if open}
			<Button
				size="sm"
				variant="ghost"
				class="h-7 px-2 text-xs"
				disabled={checking}
				onclick={() => void runCheck()}
			>
				{m.common_refresh()}
			</Button>
		{/if}
	</div>

	{#if open}
		<div class="mt-2" data-check-video-results>
			{#if checking && report === null}
				<p class="py-1 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_check_video_checking()}
				</p>
			{:else if report && report.findings.length === 0}
				<p class="py-1 text-xs text-[var(--video-editor-muted)]" data-check-video-clean>
					{skippedLine
						? m.video_editor_check_video_clean_partial()
						: m.video_editor_check_video_clean()}
				</p>
			{:else if report}
				<ul class="max-h-56 divide-y divide-[var(--video-editor-border)] overflow-y-auto">
					{#each report.findings as finding, index (findingKey(finding, index))}
						{@const key = findingKey(finding, index)}
						<li class="flex items-start gap-2 py-1.5" data-check-finding={finding.check}>
							<button
								type="button"
								class="min-w-0 flex-1 rounded px-1 py-0.5 text-start hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
								onclick={() => jumpToFinding(finding)}
							>
								<span class="block font-mono text-xs text-[var(--video-editor-muted)] tabular-nums">
									{finding.timecode}
								</span>
								<span class="block text-xs leading-snug text-[var(--video-editor-text)]">
									{formatFinding(finding)}
								</span>
							</button>
							{#if finding.fix}
								<Button
									size="sm"
									variant="outline"
									class="h-7 shrink-0 px-2 text-xs [@media(pointer:coarse)]:h-11"
									disabled={Boolean(fixingKey)}
									data-check-finding-fix
									onclick={() => void applyFix(finding, key)}
								>
									{m.video_editor_check_video_fix()}
								</Button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			{#if skippedLine}
				<p class="pt-1 text-xs text-[var(--video-editor-muted)]" data-check-video-skipped>
					{skippedLine}
				</p>
			{/if}
		</div>
	{/if}
</div>
