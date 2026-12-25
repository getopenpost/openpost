<!--
	Calm inline "Check video" section inside the existing Export menu popover.
	Runs `timeline.check` on demand, lets the user click any finding to jump to
	that frame, and offers a direct "Fix" action when a safe fix command exists.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { editorCommands } from '../../commands/registry';
	import { runLiveTimelineCheck } from '../../commands/check-commands';
	import { editorSelection } from '../../editor-selection.svelte';
	import { setCurrentFrame } from '../../timeline/actions/items';
	import type { TimelineCheckFinding } from '../../timeline/check-timeline';
	import { loadTimelineTranscripts } from '../../transcript/timeline-transcript.svelte';

	let {
		autoRun = false
	}: {
		autoRun?: boolean;
	} = $props();

	let open = $state(false);
	let checking = $state(false);
	let fixingKey = $state('');
	let findings = $state<TimelineCheckFinding[] | null>(null);

	function findingKey(finding: TimelineCheckFinding, index: number): string {
		return `${finding.check}:${finding.frame}:${finding.item_ids.join(',')}:${index}`;
	}

	export async function runCheck(): Promise<void> {
		open = true;
		checking = true;
		try {
			await loadTimelineTranscripts();
			findings = runLiveTimelineCheck().findings;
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
				findings = runLiveTimelineCheck().findings;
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
			{#if checking && findings === null}
				<p class="py-1 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_check_video_checking()}
				</p>
			{:else if findings && findings.length === 0}
				<p class="py-1 text-xs text-[var(--video-editor-muted)]" data-check-video-clean>
					{m.video_editor_check_video_clean()}
				</p>
			{:else if findings}
				<ul class="max-h-56 divide-y divide-[var(--video-editor-border)] overflow-y-auto">
					{#each findings as finding, index (findingKey(finding, index))}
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
									{finding.message}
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
		</div>
	{/if}
</div>
