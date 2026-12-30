<!--
	The Speech rail panel: transcribe, edit by text, clean up and caption, for one clip or the
	whole timeline (Descript's script view, Premiere's Text panel). Every edit runs a registered
	`speech.*` or `captions.*` command, the same ones agents call.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { MediaQuery } from 'svelte/reactivity';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import {
		EditorSwitch,
		Section,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { previewPlaybackSettings } from '../../preview/playback-settings.svelte';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { TranscriptionModel } from '@openpost/editor-shared/transcript';
	import { editorSelection } from '../../editor-selection.svelte';
	import { editorSettings } from '../../settings/editor-settings.svelte';
	import { getEditorShell } from '../../shell/editor-shell.svelte';
	import { editorCommands } from '../../commands/registry';
	import LocalWorkProgress from '../local-work-progress.svelte';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
	import {
		resolveTranscriptionEngine,
		TRANSCRIPTION_LANGUAGE_OPTIONS,
		TRANSCRIPTION_MODEL_OPTIONS
	} from '../../transcript/engine/models';
	import {
		transcriptionLanguageUiLabel,
		transcriptionModelUiLabel
	} from '../../transcript/engine/model-i18n';
	import {
		detectModelBackend,
		preferredModelBackend,
		transcriptionDownloadBytes,
		transcriptionModelEntry
	} from '../../local-ai/model-manifest';
	import { inspectLocalModelCache } from '../../local-ai/model-cache';
	import { modelDownloadNote } from '../../local-ai/model-i18n';
	import {
		cleanupCuts,
		cleanupCutSeconds,
		isSureCut,
		SPEECH_CUT_KINDS,
		type SpeechCutKind
	} from '../../transcript/speech-cleanup-candidates';
	import {
		loadTimelineTranscripts,
		timelineDeletedWordGaps,
		timelineTranscript
	} from '../../transcript/timeline-transcript.svelte';
	import { transcriptionService } from '../../transcript/transcription-service.svelte';
	import {
		analyzeQuietRanges,
		cancelSpeechTranscription,
		formatSpeechSeconds,
		largerTranscriptionModel,
		missingSpeechSeconds,
		speechCaptionLayers,
		speechCleanup,
		speechPanel,
		speechScopeClipIds,
		speechTranscriptionJobs,
		transcribableClipIds,
		transcribedModel,
		type SpeechScope
	} from '../../transcript/speech-workflow.svelte';
	import SpeechScript from './speech-script.svelte';
	import CaptionStyleControls from './caption-style-controls.svelte';

	const shell = getEditorShell();
	const wide = new MediaQuery('(min-width: 1024px)');
	const onedit = shell.scheduleAutosave;

	let highlight = $state<SpeechCutKind | null>(null);
	let autoScroll = $state(true);
	let reviewOpen = $state(false);
	let reviewLoaded = $state(false);
	let starting = $state(false);
	let modelOpen = $state(false);
	let menuButton = $state<HTMLElement | null>(null);

	function stableIds(previous: string[], next: string[]): string[] {
		if (previous.length === next.length && previous.every((id, index) => id === next[index])) {
			return previous;
		}
		return next;
	}
	let lastClipIds: string[] = [];
	let lastAudibleIds: string[] = [];
	const scope = $derived(speechPanel.scope);
	const clipIds = $derived(
		(lastClipIds = stableIds(lastClipIds, speechScopeClipIds(scope, editorSelection.ids)))
	);
	const audibleIds = $derived(
		(lastAudibleIds = stableIds(lastAudibleIds, transcribableClipIds(clipIds)))
	);
	const words = $derived(timelineTranscript(clipIds));
	const mediaIds = $derived([...new Set(words.map((word) => word.mediaId))]);
	const jobs = $derived(speechTranscriptionJobs(audibleIds));
	const busy = $derived(starting || jobs.length > 0);
	const progress = $derived.by(() => {
		if (jobs.length === 0) return null;
		const running = jobs.find((job) => job.status === 'running') ?? jobs[0]!;
		const value =
			jobs.reduce((sum, job) => sum + (job.progress?.progress ?? 0), 0) / Math.max(1, jobs.length);
		return {
			stage: running.progress?.stage ?? 'queued',
			value,
			queued: running.status === 'queued',
			receivedBytes: running.progress?.receivedBytes,
			totalBytes: running.progress?.totalBytes
		};
	});
	// Re-evaluates only when work starts or stops, so it holds the start time.
	const busySince = $derived(busy ? Date.now() : 0);
	const failure = $derived(
		audibleIds.map((id) => transcriptionService.errorForItem(id)).find(Boolean) ?? ''
	);
	const missingSeconds = $derived(words.length ? missingSpeechSeconds(audibleIds) : 0);
	const retryModel = $derived(largerTranscriptionModel(transcribedModel(audibleIds)));
	const sensitivity = $derived(editorSettings.speechCleanupSensitivity);
	const method = $derived(editorSettings.speechCleanupMethod);
	const cleanup = $derived(
		words.length ? speechCleanup(words, clipIds, sensitivity, method) : undefined
	);
	const scopeSet = $derived(new Set(clipIds));
	const gaps = $derived(
		words.length
			? timelineDeletedWordGaps().filter(
					(gap) => scopeSet.has(gap.leftItemId) || scopeSet.has(gap.rightItemId)
				)
			: []
	);
	const captionLayers = $derived(speechCaptionLayers(clipIds));
	const captionsOn = $derived(captionLayers.length > 0);
	const counts = $derived({
		filler: cleanup?.filler.length ?? 0,
		pause: cleanup?.pause.length ?? 0,
		repeat: cleanup?.repeat.filter(isSureCut).length ?? 0
	} satisfies Record<SpeechCutKind, number>);
	const highlightSeconds = $derived(
		highlight && cleanup
			? cleanupCutSeconds(
					timelineStore.items,
					timelineStore.fps,
					cleanupCuts(cleanup[highlight].filter(isSureCut))
				)
			: 0
	);

	// Stored transcripts load per media file; the key changes only when media joins the timeline.
	const timelineMediaKey = $derived(
		[...new Set(timelineStore.items.flatMap((item) => (item.mediaId ? [item.mediaId] : [])))]
			.toSorted()
			.join('|')
	);
	$effect(() => {
		if (timelineMediaKey) void loadTimelineTranscripts();
	});
	// Pauses need quiet audio; measure it once per media file while the panel shows a transcript.
	$effect(() => {
		if (cleanup?.pausesPending) void analyzeQuietRanges(mediaIds, method);
	});

	// The download note appears only until the model is on this device.
	const model = $derived(editorSettings.defaultTranscriptionModel);
	const language = $derived(editorSettings.defaultTranscriptionLanguage);
	const resolvedModel = $derived(resolveTranscriptionEngine(model, language || undefined).model);
	// Quote the size of the weights this device will fetch: WebGPU needs a working adapter.
	let modelBackend = $state(preferredModelBackend());
	void detectModelBackend().then((backend) => (modelBackend = backend));
	let downloadedModels = $state.raw<ReadonlySet<string>>(new Set());
	const needsDownload = $derived(!downloadedModels.has(transcriptionModelEntry(resolvedModel).id));
	const downloadNote = $derived(
		modelDownloadNote(
			transcriptionDownloadBytes(
				resolvedModel,
				editorSettings.defaultTranscriptionQuantization,
				modelBackend
			)
		)
	);
	$effect(() => {
		const entry = transcriptionModelEntry(resolvedModel);
		if (downloadedModels.has(entry.id) || busy) return;
		void inspectLocalModelCache(entry).then((summary) => {
			if (summary.downloaded) downloadedModels = new Set([...downloadedModels, entry.id]);
		});
	});

	const scopeArgs = $derived<Record<string, string | readonly string[]>>(
		scope === 'clip' ? { itemIds: clipIds } : { scope: 'timeline' }
	);

	async function transcribe(options: { force?: boolean; model?: TranscriptionModel } = {}) {
		if (busy || audibleIds.length === 0) return;
		starting = true;
		try {
			await editorCommands.invoke('speech.transcribe', {
				...scopeArgs,
				captions: captionsOn,
				...(options.force && { force: true }),
				...(options.model && { model: options.model })
			});
		} finally {
			starting = false;
		}
	}

	function applyChip(kind: SpeechCutKind) {
		const id =
			kind === 'filler'
				? 'speech.removeFillers'
				: kind === 'pause'
					? 'speech.shortenPauses'
					: 'speech.removeRepeats';
		void editorCommands.invoke(id, scopeArgs).then((result) => {
			if (result.ok) highlight = null;
		});
	}

	function setScope(next: SpeechScope) {
		speechPanel.scope = next;
		highlight = null;
	}

	function chipLabel(kind: SpeechCutKind): string {
		if (kind === 'filler') return m.video_editor_speech_fillers();
		if (kind === 'pause') return m.video_editor_speech_pauses();
		return m.video_editor_speech_repeats();
	}

	function chipHint(kind: SpeechCutKind): string {
		if (kind === 'filler') return m.video_editor_speech_fillers_hint();
		if (kind === 'pause') return m.video_editor_speech_pauses_hint();
		return m.video_editor_speech_repeats_hint();
	}

	function stageLabel(stage: string): string {
		if (stage === 'downloading') return m.video_editor_transcribe_downloading();
		if (stage === 'preparing') return m.video_editor_transcribe_preparing();
		if (stage === 'decoding') return m.video_editor_beat_decoding();
		if (stage === 'queued') return m.video_editor_speech_queued();
		return m.video_editor_transcribing();
	}

	const modelOptions = $derived(
		TRANSCRIPTION_MODEL_OPTIONS.map((option) => ({
			value: option.value,
			label: transcriptionModelUiLabel(option.value)
		}))
	);
	const languageOptions = $derived(
		TRANSCRIPTION_LANGUAGE_OPTIONS.map((option) => ({
			value: option.value || 'auto',
			label: transcriptionLanguageUiLabel(option.value)
		}))
	);
</script>

<div class="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="speech-panel">
	<div
		class="flex shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] px-2 py-1.5"
	>
		<SegmentedControl
			label={m.video_editor_speech_scope()}
			value={scope}
			options={[
				{ value: 'clip', label: m.video_editor_speech_scope_clip() },
				{ value: 'timeline', label: m.video_editor_export_range_all() }
			]}
			class="min-w-0 flex-1"
			onchange={setScope}
		/>
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button
						{...props}
						bind:ref={menuButton}
						size="icon-xs"
						variant="ghost"
						aria-label={m.video_editor_speech_menu()}
					>
						<ThemeIcon role="more-horizontal" class="size-4" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content class="video-editor-theme w-56" align="end">
				<DropdownMenu.Item
					disabled={busy || words.length === 0}
					onclick={() => void transcribe({ force: true })}
				>
					{m.video_editor_speech_transcribe_again()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => (modelOpen = true)}>
					{m.video_editor_speech_model_language()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Item onclick={() => void editorCommands.invoke('captions.import')}>
					{m.video_editor_import_captions()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={words.length === 0}
					onclick={() =>
						void editorCommands.invoke('captions.export', { ...scopeArgs, format: 'srt' })}
				>
					{m.video_editor_speech_export_srt()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={words.length === 0}
					onclick={() =>
						void editorCommands.invoke('captions.export', { ...scopeArgs, format: 'vtt' })}
				>
					{m.video_editor_speech_export_vtt()}
				</DropdownMenu.Item>
				<DropdownMenu.Item
					disabled={words.length === 0}
					onclick={() => void editorCommands.invoke('speech.copyText', scopeArgs)}
				>
					{m.video_editor_speech_copy_text()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.CheckboxItem bind:checked={autoScroll}>
					{m.video_editor_speech_follow_playback()}
				</DropdownMenu.CheckboxItem>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		<Popover.Root bind:open={modelOpen}>
			<Popover.Content
				customAnchor={menuButton}
				side="bottom"
				align="end"
				collisionPadding={8}
				class="video-editor-theme w-72 p-2"
				data-density="editor"
			>
				<p class="px-0.5 pb-1 text-xs font-medium">{m.video_editor_speech_model_language()}</p>
				<SelectRow
					label={m.video_editor_transcribe_model()}
					value={model}
					options={modelOptions}
					onchange={(value) =>
						editorSettings.set('defaultTranscriptionModel', value as TranscriptionModel)}
				/>
				<SelectRow
					label={m.common_language()}
					value={language || 'auto'}
					options={languageOptions}
					onchange={(value) =>
						editorSettings.set('defaultTranscriptionLanguage', value === 'auto' ? '' : value)}
				/>
				{#if needsDownload}
					<p class="px-0.5 pt-1 text-xs text-[var(--video-editor-muted)]">{downloadNote}</p>
				{/if}
				<Button
					size="xs"
					variant="ghost"
					class="mt-1"
					onclick={() => {
						modelOpen = false;
						shell.dialogs.openSettings('models');
					}}
				>
					{m.video_editor_manage_models()}
				</Button>
			</Popover.Content>
		</Popover.Root>
	</div>

	{#if busy}
		{@const downloading = progress?.stage === 'downloading'}
		{@const finishing = (progress?.value ?? 0) >= 0.995 && !downloading}
		<div
			class="shrink-0 border-b border-[var(--video-editor-border)] px-2.5 py-2"
			data-speech-progress
		>
			<LocalWorkProgress
				label={finishing
					? m.video_editor_transcribe_finishing()
					: stageLabel(progress?.stage ?? 'preparing')}
				fraction={finishing ? null : (progress?.value ?? null)}
				receivedBytes={downloading ? progress?.receivedBytes : undefined}
				totalBytes={downloading ? progress?.totalBytes : undefined}
				startedAt={busySince}
				phase={progress?.stage}
			>
				{#snippet actions()}
					<Button size="xs" variant="ghost" onclick={() => cancelSpeechTranscription(audibleIds)}>
						{m.common_cancel()}
					</Button>
				{/snippet}
			</LocalWorkProgress>
		</div>
	{/if}

	{#if failure && !busy}
		<InlineNotice tone="error" size="compact" class="mx-2 mt-2 shrink-0" message={failure}>
			{#snippet actions()}
				<Button size="xs" variant="outline" onclick={() => void transcribe({ force: true })}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if words.length === 0}
		{#if !busy}
			<div class="my-auto px-3 py-6" data-speech-empty>
				<div
					class="flex flex-col items-center gap-2.5 rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-control)]/50 px-4 py-5 text-center"
				>
					<span
						class="flex size-9 items-center justify-center rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-muted)]"
						aria-hidden="true"
					>
						<ProtectedIcon icon="editor-speech" class="size-4" />
					</span>
					<p class="text-[13px] leading-snug font-medium text-[var(--video-editor-text)]">
						{m.video_editor_speech_empty_title()}
					</p>
					{#if audibleIds.length === 0}
						<p class="text-xs leading-relaxed text-[var(--video-editor-muted)]">
							{scope === 'clip'
								? m.video_editor_speech_empty_select_clip()
								: m.video_editor_speech_empty_add_clip()}
						</p>
						<Button
							size="sm"
							variant="outline"
							class="mt-0.5"
							onclick={() => void editorCommands.invoke('captions.import')}
						>
							{m.video_editor_import_captions()}
						</Button>
					{:else}
						<Button size="sm" class="mt-0.5" onclick={() => void transcribe()}>
							{m.video_editor_speech_transcribe()}
						</Button>
						{#if needsDownload}
							<p class="text-xs text-[var(--video-editor-muted)] tabular-nums">
								{downloadNote}
							</p>
						{/if}
					{/if}
				</div>
			</div>
		{/if}
	{:else}
		{#if missingSeconds > 0 && !busy}
			<InlineNotice
				tone="warning"
				size="compact"
				class="mx-2 mt-2 shrink-0"
				message={m.video_editor_speech_missing({ seconds: Math.round(missingSeconds) })}
			>
				{#snippet actions()}
					{#if retryModel}
						<Button
							size="xs"
							variant="outline"
							onclick={() => void transcribe({ force: true, model: retryModel })}
						>
							{m.video_editor_speech_retry_with({
								model: transcriptionModelUiLabel(retryModel)
							})}
						</Button>
					{/if}
				{/snippet}
			</InlineNotice>
		{/if}
		<div
			class="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--video-editor-border)] px-2 py-1.5"
			role="group"
			aria-label={m.video_editor_speech_cleanup()}
		>
			{#each SPEECH_CUT_KINDS as kind (kind)}
				{@const count = counts[kind]}
				{@const pending = kind === 'pause' && cleanup?.pausesPending}
				{@const none = count === 0 && !pending}
				<Tip label={none ? m.video_editor_speech_none_found() : chipHint(kind)}>
					{#snippet trigger(props)}
						<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
						<span {...props} class="inline-flex" tabindex={none ? 0 : undefined}>
							<button
								type="button"
								class="speech-chip"
								aria-pressed={highlight === kind}
								disabled={none}
								data-speech-chip={kind}
								onclick={() => (highlight = highlight === kind ? null : kind)}
							>
								{chipLabel(kind)}
								{#if pending}
									<span class="text-[var(--video-editor-muted)]">…</span>
								{:else if count > 0}
									<span class="tabular-nums">{count}</span>
								{/if}
							</button>
						</span>
					{/snippet}
				</Tip>
			{/each}
			{#if counts.filler + counts.pause + (cleanup?.repeat.length ?? 0) > 0}
				<div class="flex w-full items-center gap-1 pt-0.5">
					{#if highlight && counts[highlight] > 0}
						<Tip
							label={m.video_editor_speech_chip_summary({
								count: counts[highlight],
								duration: formatSpeechSeconds(highlightSeconds)
							})}
						>
							{#snippet trigger(props)}
								<Button
									{...props}
									size="xs"
									variant="outline"
									onclick={() => applyChip(highlight!)}
								>
									{highlight === 'pause'
										? m.video_editor_speech_shorten_all_pauses()
										: m.video_editor_speech_remove_action_seconds({
												action:
													highlight === 'filler'
														? m.video_editor_speech_remove_fillers()
														: m.video_editor_speech_remove_repeats(),
												duration: formatSpeechSeconds(highlightSeconds)
											})}
								</Button>
							{/snippet}
						</Tip>
					{/if}
					<Button
						size="xs"
						variant="ghost"
						class="ms-auto px-1.5"
						onclick={() => {
							reviewLoaded = true;
							reviewOpen = true;
						}}
					>
						{m.video_editor_speech_review()}
					</Button>
				</div>
			{/if}
		</div>
		<SpeechScript
			{words}
			{gaps}
			{cleanup}
			{highlight}
			{autoScroll}
			{onedit}
			ontextinserted={shell.onTranscriptTextInserted}
		/>
		<div class="max-h-[42%] shrink-0 overflow-y-auto">
			<Section
				id="speech.captions"
				label={m.video_editor_speech_captions()}
				summary={captionsOn ? undefined : m.video_editor_export_captions_off()}
				defaultOpen={wide.current}
			>
				{#snippet actions()}
					<EditorSwitch
						label={m.video_editor_speech_captions()}
						checked={captionsOn}
						onchange={(on) =>
							void editorCommands.invoke('captions.enable', { ...scopeArgs, enabled: on })}
					/>
				{/snippet}
				{#if captionsOn}
					<!-- Safe area first: at 1280x800 the style controls would push it out of view. -->
					<SwitchRow
						class="px-2.5"
						label={m.video_editor_preview_safe_area()}
						checked={previewPlaybackSettings.safeArea}
						onchange={(on) => previewPlaybackSettings.setSafeArea(on)}
					/>
					<CaptionStyleControls layers={captionLayers} variant="panel" {onedit} />
				{/if}
			</Section>
		</div>
	{/if}
</div>

{#if reviewLoaded && cleanup}
	{#await import('./speech-review-sheet.svelte') then { default: SpeechReviewSheet }}
		<SpeechReviewSheet bind:open={reviewOpen} {cleanup} {scopeArgs} />
	{/await}
{/if}

<style>
	.speech-chip {
		display: inline-flex;
		min-height: 1.5rem;
		align-items: center;
		gap: 0.25rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 999px;
		padding-inline: 0.45rem;
		font-size: 0.75rem;
		color: var(--video-editor-text);
	}
	.speech-chip:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
	}
	.speech-chip:focus-visible {
		outline: 2px solid var(--video-editor-focus);
	}
	.speech-chip:disabled {
		color: var(--video-editor-muted);
		opacity: 0.6;
	}
	.speech-chip[aria-pressed='true'] {
		border-color: var(--video-editor-warning-text);
		background: color-mix(in oklch, var(--video-editor-warning) 32%, transparent);
	}
	@media (pointer: coarse) {
		.speech-chip {
			min-height: 44px;
		}
	}
</style>
