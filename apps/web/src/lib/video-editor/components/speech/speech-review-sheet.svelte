<!--
	Review sheet for speech cleanup: every suggestion grouped as Fillers, Pauses, Repeats and
	Sounds without words, one sensitivity slider, and the pause method behind the settings icon. Applying runs
	`speech.cleanup` with the checked suggestions, one undoable edit.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { mergeProps } from 'bits-ui';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { ControlRow, SegmentedRow } from '#lib/components/editor-density/index.ts';
	import { EditorSlider as Slider } from '#lib/components/editor-density/index.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { editorCommands } from '../../commands/registry';
	import { editorSession } from '../../editor.svelte';
	import { editorSettings } from '../../settings/editor-settings.svelte';
	import { setCurrentFrame } from '../../timeline/actions/items';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
	import { sourceSecondsToTimelineFrame } from '../../timeline/utils/media-item-frames';
	import { CLEANUP_SENSITIVITIES, type CleanupSensitivity } from '../../transcript/speech-cleanup';
	import {
		cleanupCuts,
		cleanupCutSeconds,
		SPEECH_CLEANUP_KINDS,
		type SpeechCleanupCandidate,
		type SpeechCleanupCandidates,
		type SpeechCleanupKind
	} from '../../transcript/speech-cleanup-candidates';
	import { formatSpeechSeconds, formatSpeechTime } from '../../transcript/speech-workflow.svelte';

	let {
		open = $bindable(false),
		cleanup,
		scopeArgs
	}: {
		open?: boolean;
		cleanup: SpeechCleanupCandidates;
		scopeArgs: Record<string, string | readonly string[]>;
	} = $props();

	let unchecked = $state.raw<ReadonlySet<string>>(new Set());
	/** Repeats and sounds are never cut unless someone picks them: both take a listen. */
	let picked = $state.raw<ReadonlySet<string>>(new Set());
	let pauseMode = $state<'shorten' | 'remove'>('shorten');
	let applying = $state(false);

	// The slider previews a drag here and saves the setting once on release.
	let sensitivityDraft = $state<number | null>(null);
	const sensitivityIndex = $derived(
		sensitivityDraft ??
			Math.max(0, CLEANUP_SENSITIVITIES.indexOf(editorSettings.speechCleanupSensitivity))
	);
	const pauseKeep = $derived(pauseMode === 'shorten' ? undefined : 0);

	const needsPick = (kind: SpeechCleanupKind) => kind === 'repeat' || kind === 'sound';

	function isChecked(candidate: SpeechCleanupCandidate): boolean {
		return needsPick(candidate.kind) ? picked.has(candidate.id) : !unchecked.has(candidate.id);
	}

	const chosen = $derived(SPEECH_CLEANUP_KINDS.flatMap((kind) => cleanup[kind].filter(isChecked)));
	const chosenSeconds = $derived(
		cleanupCutSeconds(timelineStore.items, timelineStore.fps, cleanupCuts(chosen, pauseKeep))
	);

	function toggle(candidate: SpeechCleanupCandidate, on: boolean): void {
		if (needsPick(candidate.kind)) {
			const next = new Set(picked);
			if (on) next.add(candidate.id);
			else next.delete(candidate.id);
			picked = next;
			return;
		}
		const next = new Set(unchecked);
		if (on) next.delete(candidate.id);
		else next.add(candidate.id);
		unchecked = next;
	}

	function toggleGroup(kind: SpeechCleanupKind, on: boolean): void {
		for (const candidate of cleanup[kind]) toggle(candidate, on);
	}

	function groupLabel(kind: SpeechCleanupKind): string {
		if (kind === 'filler') return m.video_editor_speech_fillers();
		if (kind === 'pause') return m.video_editor_speech_pauses();
		if (kind === 'sound') return m.video_editor_speech_sounds();
		return m.video_editor_speech_repeats();
	}

	function sensitivityLabel(level: CleanupSensitivity): string {
		if (level === 'conservative') return m.video_editor_cleanup_preset_conservative();
		if (level === 'aggressive') return m.video_editor_cleanup_preset_aggressive();
		return m.video_editor_layout_preset_balanced();
	}

	function rowLabel(candidate: SpeechCleanupCandidate): string {
		const duration = formatSpeechSeconds(candidate.end - candidate.start);
		if (candidate.kind === 'pause') return m.video_editor_speech_pause_seconds({ duration });
		if (candidate.kind === 'sound')
			return m.video_editor_speech_sound_seconds({ duration, words: candidate.text }).trim();
		return candidate.text;
	}

	/** Play the suggestion with a little context on both sides. */
	function preview(candidate: SpeechCleanupCandidate): void {
		const item = timelineStore.itemById.get(candidate.sourceItemId);
		if (!item) return;
		const fps = timelineStore.fps;
		const first = sourceSecondsToTimelineFrame(item, candidate.start, fps);
		const last = sourceSecondsToTimelineFrame(item, candidate.end, fps);
		const context = Math.round(fps * 1.5);
		const start = Math.max(item.from, Math.min(first, last) - context);
		const end = Math.min(item.from + item.durationInFrames, Math.max(first, last) + context);
		editorSession.pausePlayback();
		setCurrentFrame(start);
		editorSession.syncTimelineClock();
		editorSession.startPlayback({ start, end: Math.max(start + 1, end) });
	}

	async function apply(): Promise<void> {
		if (applying || chosen.length === 0) return;
		applying = true;
		editorSession.pausePlayback();
		try {
			const result = await editorCommands.invoke('speech.cleanup', {
				...scopeArgs,
				candidateIds: chosen.map((candidate) => candidate.id),
				...(pauseKeep !== undefined && { pauseKeepSeconds: pauseKeep })
			});
			if (result.ok) open = false;
		} finally {
			applying = false;
		}
	}
</script>

<Sheet.Root bind:open>
	<Sheet.Content
		side="right"
		class="video-editor-theme w-full gap-0 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] data-[side=right]:w-full data-[side=right]:sm:max-w-md"
		data-density="editor"
		data-speech-review
	>
		<Sheet.Header class="border-b border-[var(--video-editor-border)] px-4 py-3 pe-12">
			<div class="flex items-center gap-2">
				<Sheet.Title class="min-w-0 flex-1 text-base">
					{m.video_editor_speech_review_title()}
				</Sheet.Title>
				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Tip label={m.video_editor_speech_method()}>
								{#snippet trigger(tipProps)}
									<Button
										{...mergeProps(props, tipProps)}
										size="icon-xs"
										variant="ghost"
										aria-label={m.video_editor_speech_method()}
									>
										<ThemeIcon role="settings" class="size-4" />
									</Button>
								{/snippet}
							</Tip>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content
						align="end"
						collisionPadding={8}
						class="video-editor-theme w-72 p-2"
						data-density="editor"
					>
						<SegmentedRow
							label={m.video_editor_speech_method()}
							value={editorSettings.speechCleanupMethod}
							options={[
								{ value: 'signal', label: m.video_editor_speech_method_signal() },
								{ value: 'speech', label: m.video_editor_transcribe_model() }
							]}
							onchange={(value) => editorSettings.set('speechCleanupMethod', value)}
						/>
					</Popover.Content>
				</Popover.Root>
			</div>
		</Sheet.Header>
		<div class="shrink-0 border-b border-[var(--video-editor-border)] px-3 py-2">
			<ControlRow label={m.video_editor_speech_sensitivity()}>
				<Slider
					class="min-w-0 flex-1"
					label={m.video_editor_speech_sensitivity()}
					value={sensitivityIndex}
					min={0}
					max={CLEANUP_SENSITIVITIES.length - 1}
					step={1}
					valueText={sensitivityLabel(CLEANUP_SENSITIVITIES[sensitivityIndex]!)}
					oninput={(value) => (sensitivityDraft = value)}
					oncancel={() => (sensitivityDraft = null)}
					oncommit={(value) => {
						sensitivityDraft = null;
						editorSettings.set(
							'speechCleanupSensitivity',
							CLEANUP_SENSITIVITIES[Math.round(value)] ?? 'balanced'
						);
					}}
				/>
				<span class="w-20 shrink-0 truncate text-end text-xs text-[var(--video-editor-muted)]">
					{sensitivityLabel(CLEANUP_SENSITIVITIES[sensitivityIndex]!)}
				</span>
			</ControlRow>
			{#if cleanup.pause.length > 0}
				<SegmentedRow
					label={m.video_editor_speech_pauses()}
					value={pauseMode}
					options={[
						{ value: 'shorten', label: m.video_editor_speech_pause_keep_short() },
						{ value: 'remove', label: m.common_remove() }
					]}
					onchange={(value) => (pauseMode = value)}
				/>
			{/if}
		</div>
		<div class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
			{#each SPEECH_CLEANUP_KINDS as kind (kind)}
				{@const group = cleanup[kind]}
				{#if group.length > 0}
					{@const all = group.every(isChecked)}
					<section class="pb-3" aria-label={groupLabel(kind)} data-review-group={kind}>
						<label class="flex min-h-7 items-center gap-2 px-1 text-xs font-medium">
							<Checkbox
								checked={all}
								indeterminate={!all && group.some(isChecked)}
								aria-label={groupLabel(kind)}
								onCheckedChange={(on) => toggleGroup(kind, on === true)}
							/>
							<span class="flex-1">{groupLabel(kind)}</span>
							<span class="text-[var(--video-editor-muted)] tabular-nums">{group.length}</span>
						</label>
						<ul class="flex flex-col">
							{#each group as candidate (candidate.id)}
								<li
									class="flex min-h-7 items-center gap-2 rounded px-1 hover:bg-[var(--video-editor-control-hover)] [@media(pointer:coarse)]:min-h-11"
								>
									<Checkbox
										checked={isChecked(candidate)}
										aria-label={rowLabel(candidate)}
										onCheckedChange={(on) => toggle(candidate, on === true)}
									/>
									<span class="min-w-0 flex-1 truncate text-xs" dir="auto">
										{rowLabel(candidate)}
									</span>
									<span class="shrink-0 text-xs text-[var(--video-editor-muted)] tabular-nums">
										{formatSpeechTime(candidate.timelineFrame)}
									</span>
									<Button
										size="icon-xs"
										variant="ghost"
										aria-label={m.video_editor_speech_preview({ label: rowLabel(candidate) })}
										onclick={() => preview(candidate)}
									>
										<ProtectedIcon icon="play" class="size-3.5" />
									</Button>
								</li>
							{/each}
						</ul>
					</section>
				{/if}
			{/each}
		</div>
		<div
			class="flex shrink-0 items-center gap-2 border-t border-[var(--video-editor-border)] px-4 py-3"
		>
			<span class="min-w-0 flex-1 truncate text-xs text-[var(--video-editor-muted)] tabular-nums">
				{m.common_selected({ count: chosen.length })}
			</span>
			<Button size="sm" variant="ghost" onclick={() => (open = false)}>{m.common_cancel()}</Button>
			<Button size="sm" disabled={chosen.length === 0 || applying} onclick={() => void apply()}>
				{m.video_editor_speech_remove_seconds({
					duration: formatSpeechSeconds(chosenSeconds)
				})}
			</Button>
		</div>
	</Sheet.Content>
</Sheet.Root>
