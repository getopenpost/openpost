<script lang="ts">
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Select from '@openpost/ui/components/select';
	import { Slider } from '@openpost/ui/components/slider';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { EditorTabs } from '#lib/components/editor-density/index.ts';
	import { List as TabsList, Trigger as TabsTrigger } from '@openpost/ui/components/tabs';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		clearActiveMediaDrag,
		mediaDragData,
		writeMediaDragData
	} from '#lib/video-editor/media/media-drag.ts';
	import {
		LOCAL_TTS_ENGINE_OPTIONS,
		LOCAL_TTS_EXPRESSIVE_TAG_OPTIONS,
		LOCAL_TTS_LANGUAGE_OPTIONS,
		defaultLocalTtsVoice,
		generateLocalSpeech,
		isLocalTtsSupported,
		localTtsSpeedRange,
		localTtsTags,
		localTtsVoiceOptions,
		type LocalTtsEngine,
		type LocalTtsGenerateOptions
	} from '#lib/video-editor/local-ai/tts/registry.ts';
	import {
		getStoredLocalTtsEngine,
		setStoredLocalTtsEngine
	} from '#lib/video-editor/local-ai/tts/preferences.ts';
	import {
		commitGeneratedAudio,
		type CommitGeneratedAudioOptions
	} from '#lib/video-editor/local-ai/commit-generated-audio.ts';
	import type {
		GeneratedAudio,
		LocalGenerationProgress,
		TextVoiceRequest
	} from '#lib/video-editor/local-ai/types.ts';
	import { mediaTaskId, mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
	import { inspectLocalModelCache } from '#lib/video-editor/local-ai/model-cache.ts';
	import { modelDownloadNote } from '#lib/video-editor/local-ai/model-i18n.ts';
	import {
		detectModelBackend,
		localModel,
		preferredModelBackend
	} from '#lib/video-editor/local-ai/model-manifest.ts';
	import GeneratePanel from '#lib/components/media-generation/generate-panel.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		placeGeneratedMedia,
		saveCurrentFrame
	} from '#lib/video-editor/media/generated-media.ts';
	import LocalMusicPanel from './local-music-panel.svelte';
	import LocalWorkProgress from './local-work-progress.svelte';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { transcriptionLanguageUiLabel } from '#lib/video-editor/transcript/engine/model-i18n.ts';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';

	type GenerateSpeech = (options: LocalTtsGenerateOptions) => Promise<GeneratedAudio>;
	type CommitAudio = typeof commitGeneratedAudio;

	let {
		projectId,
		oninserted,
		generateSpeech = generateLocalSpeech,
		commitAudio = commitGeneratedAudio,
		supported,
		textVoiceRequest = null,
		importProjectAsset
	}: {
		projectId: string;
		oninserted: (itemId: string) => void;
		generateSpeech?: GenerateSpeech;
		commitAudio?: CommitAudio;
		supported?: boolean;
		textVoiceRequest?: TextVoiceRequest | null;
		importProjectAsset?: ProjectAssetImporter;
	} = $props();

	interface Generation {
		id: string;
		result: GeneratedAudio;
		url: string;
		engine: LocalTtsEngine;
		voice: string;
		sourceTextItemId?: string;
		mediaId?: string;
		saving: boolean;
	}

	const initialEngine = getStoredLocalTtsEngine();
	let text = $state('');
	let engine = $state<LocalTtsEngine>(initialEngine);
	let voice = $state(defaultLocalTtsVoice(initialEngine));
	let language = $state('auto');
	let speed = $state(1);
	let generating = $state(false);
	let progress = $state<LocalGenerationProgress | null>(null);
	let generationStartedAt = $state(0);
	let error = $state('');
	let generations = $state<Generation[]>([]);
	const shell = getEditorShell();
	let activeTab = $state<'voice' | 'music' | 'media'>('voice');
	const workspaceId = $derived(shell.env.workspaceId ?? workspaceCtx.currentWorkspace?.id ?? '');
	let scriptTextarea = $state<HTMLTextAreaElement | null>(null);
	let abortController: AbortController | null = null;
	let sourceTextItemId = $state<string | null>(null);
	let handledTextVoiceRequestId = $state<string | null>(null);
	const voiceOptions = $derived(localTtsVoiceOptions(engine));
	const speedRange = $derived(localTtsSpeedRange(engine));
	/** Voice sets by what they speak, not by model name. */
	function engineLabel(value: LocalTtsEngine): string {
		return value === 'kokoro'
			? m.video_editor_local_ai_engine_english()
			: m.video_editor_local_ai_engine_multilingual();
	}
	const engineSupported = $derived(supported ?? isLocalTtsSupported(engine));

	// Quote the first download before Generate starts it; the note goes once the voice is on this device.
	let modelBackend = $state(preferredModelBackend());
	void detectModelBackend().then((backend) => (modelBackend = backend));
	let downloadedModels = $state.raw<ReadonlySet<string>>(new Set());
	const voiceModel = $derived(localModel(engine === 'kokoro' ? 'kokoro-tts' : 'supertonic-tts'));
	const downloadNote = $derived(
		voiceModel && !downloadedModels.has(voiceModel.id)
			? modelDownloadNote(voiceModel.downloadBytes[modelBackend])
			: ''
	);
	$effect(() => {
		const entry = voiceModel;
		if (!entry || downloadedModels.has(entry.id) || generating) return;
		void inspectLocalModelCache(entry).then((summary) => {
			if (summary.downloaded) downloadedModels = new Set([...downloadedModels, entry.id]);
		});
	});

	$effect(() => {
		if (!textVoiceRequest || textVoiceRequest.id === handledTextVoiceRequestId) return;
		handledTextVoiceRequestId = textVoiceRequest.id;
		sourceTextItemId = textVoiceRequest.sourceTextItemId;
		text = textVoiceRequest.text;
		activeTab = 'voice';
	});

	function changeEngine(value: string): void {
		const nextEngine = LOCAL_TTS_ENGINE_OPTIONS.find((option) => option.value === value)?.value;
		if (!nextEngine) return;
		engine = nextEngine;
		setStoredLocalTtsEngine(engine);
		voice = defaultLocalTtsVoice(engine);
		const range = localTtsSpeedRange(engine);
		speed = Math.min(range.max, Math.max(range.min, speed));
	}

	function stageLabel(stage: LocalGenerationProgress['stage']): string {
		if (stage === 'downloading') return m.video_editor_local_ai_downloading();
		if (stage === 'preparing') return m.video_editor_local_ai_preparing();
		if (stage === 'finalizing') return m.video_editor_local_ai_finalizing();
		return m.video_editor_local_ai_generating();
	}

	function expressiveTagLabel(tag: string): string {
		if (tag === '<laugh>') return m.video_editor_local_ai_expressive_laugh();
		if (tag === '<breath>') return m.video_editor_local_ai_expressive_breath();
		return m.video_editor_local_ai_expressive_sigh();
	}

	function insertExpressiveTag(tag: string): void {
		const textarea = scriptTextarea;
		if (!textarea) return;
		const start = textarea.selectionStart ?? text.length;
		const end = textarea.selectionEnd ?? start;
		text = `${text.slice(0, start)}${tag}${text.slice(end)}`;
		queueMicrotask(() => {
			if (!textarea.isConnected) return;
			const nextPosition = start + tag.length;
			textarea.focus();
			textarea.setSelectionRange(nextPosition, nextPosition);
		});
	}

	async function generate(): Promise<void> {
		if (generating || !engineSupported || !text.trim()) return;
		generating = true;
		generationStartedAt = Date.now();
		error = '';
		progress = null;
		const abort = new AbortController();
		abortController = abort;
		const taskId = mediaTaskId('voice-generation', projectId);
		const taskRevision = mediaTasks.start({
			id: taskId,
			kind: 'voice-generation',
			label: m.video_editor_local_ai_voice(),
			stage: 'preparing',
			progress: null,
			onCancel: () => abort.abort()
		});
		try {
			const requestedEngine = engine;
			const requestedVoice = voice;
			const requestedSourceTextItemId = sourceTextItemId ?? undefined;
			const result = await generateSpeech({
				engine: requestedEngine,
				text,
				voice: requestedVoice,
				language,
				speed,
				signal: abort.signal,
				onProgress: (next) => {
					progress = next;
					mediaTasks.update(
						taskId,
						{
							stage: next.stage,
							progress: next.progress,
							receivedBytes: next.receivedBytes,
							totalBytes: next.totalBytes
						},
						taskRevision
					);
				}
			});
			generations = [
				{
					id: crypto.randomUUID(),
					result,
					url: URL.createObjectURL(result.blob),
					engine: requestedEngine,
					voice: requestedVoice,
					sourceTextItemId: requestedSourceTextItemId,
					saving: false
				},
				...generations
			];
		} catch (caught) {
			if (!isAbortError(caught)) {
				error = toUserMessage(caught, m.video_editor_voice_generate_failed());
			}
		} finally {
			mediaTasks.finish(taskId, taskRevision);
			if (abortController === abort) abortController = null;
			generating = false;
			progress = null;
		}
	}

	function cancel(): void {
		abortController?.abort();
	}

	async function save(generation: Generation, insert: boolean): Promise<void> {
		if (generation.saving) return;
		generation.saving = true;
		error = '';
		try {
			const options: CommitGeneratedAudioOptions = {
				projectId,
				tags: localTtsTags(generation.engine, generation.voice),
				importAsset: importProjectAsset,
				existingMediaId: generation.mediaId,
				...(insert &&
					(generation.sourceTextItemId
						? { sourceTextItemId: generation.sourceTextItemId }
						: { insertAtFrame: timelineStore.currentFrame }))
			};
			const committed = await commitAudio(generation.result, options);
			generation.mediaId = committed.media.id;
			if (committed.itemId) oninserted(committed.itemId);
		} catch (caught) {
			error = toUserMessage(caught, m.video_editor_generated_audio_save_failed());
		} finally {
			generation.saving = false;
		}
	}

	async function placeGenerated(mediaIds: string[]): Promise<void> {
		const target = workspaceId;
		const itemId = await placeGeneratedMedia(mediaIds, (id) =>
			shell.imports.importWorkspaceMedia(id, { workspaceId: target })
		);
		if (itemId) shell.selectInserted(itemId);
	}

	function remove(generation: Generation): void {
		URL.revokeObjectURL(generation.url);
		generations = generations.filter((candidate) => candidate.id !== generation.id);
	}

	function startPreviewDrag(event: DragEvent, generation: Generation): void {
		if (!event.dataTransfer || generation.saving || !generation.mediaId) return;
		// Linked voice previews keep their text-item link through the Add button only.
		if (generation.sourceTextItemId !== undefined) return;
		writeMediaDragData(
			event.dataTransfer,
			mediaDragData('media', generation.mediaId, generation.voice)
		);
	}

	onDestroy(() => {
		abortController?.abort();
		for (const generation of generations) URL.revokeObjectURL(generation.url);
	});
</script>

<div class="flex h-full min-h-0 flex-col" data-testid="local-ai-panel">
	<EditorTabs
		value={activeTab}
		onValueChange={(value) =>
			(activeTab = value === 'music' || value === 'media' ? value : 'voice')}
		class="shrink-0 border-b border-[var(--video-editor-border)]"
	>
		<TabsList aria-label={m.video_editor_local_ai_mode()}>
			<TabsTrigger value="voice">{m.video_editor_local_ai_voice()}</TabsTrigger>
			<TabsTrigger value="music">{m.video_editor_local_music()}</TabsTrigger>
			{#if workspaceId}
				<TabsTrigger value="media">{m.generation_editor_tab()}</TabsTrigger>
			{/if}
		</TabsList>
	</EditorTabs>
	{#if activeTab === 'voice'}
		<div class="flex min-h-0 flex-1 flex-col">
			<div class="space-y-1.5 border-b border-[var(--video-editor-border)] p-2">
				{#if sourceTextItemId}
					<div
						class="flex items-center justify-between gap-2 rounded border border-[var(--video-editor-focus-border)] bg-[var(--video-editor-selection)] px-2 py-1 text-xs text-[var(--video-editor-selection-text)]"
						role="status"
					>
						<span>{m.video_editor_local_ai_linked_text_hint()}</span>
						<button
							type="button"
							class="shrink-0 rounded px-1 py-0.5 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							onclick={() => (sourceTextItemId = null)}
						>
							{m.video_editor_local_ai_unlink_text()}
						</button>
					</div>
				{/if}
				<label for="local-ai-script" class="block text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_local_ai_script()}
				</label>
				<Textarea
					size="xs"
					bind:ref={scriptTextarea}
					id="local-ai-script"
					class="mt-0.5 min-h-24 resize-y"
					bind:value={text}
					disabled={generating}
					placeholder={m.video_editor_local_ai_script_placeholder()}
					maxlength={5000}
				/>
				{#if engine === 'supertonic'}
					<div
						role="group"
						class="flex flex-wrap items-center gap-1"
						aria-label={m.video_editor_local_ai_expressive_tags()}
					>
						<span class="text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_local_ai_expressive_tags()}
						</span>
						{#each LOCAL_TTS_EXPRESSIVE_TAG_OPTIONS as tag}
							<Button
								type="button"
								size="xs"
								variant="outline"
								class="min-h-6 px-2 text-xs [@media(pointer:coarse)]:min-h-11"
								disabled={generating}
								onclick={() => insertExpressiveTag(tag.value)}
							>
								{expressiveTagLabel(tag.value)}
							</Button>
						{/each}
					</div>
				{/if}

				<div>
					<label for="local-ai-engine" class="block text-xs text-[var(--video-editor-muted)]">
						{m.video_editor_local_ai_engine()}
					</label>
					<Select.Root
						type="single"
						value={engine}
						disabled={generating}
						onValueChange={changeEngine}
					>
						<Select.Trigger
							size="xs"
							id="local-ai-engine"
							aria-label={m.video_editor_local_ai_engine()}
							class="mt-0.5 w-full"
						>
							<span class="truncate">{engineLabel(engine)}</span>
						</Select.Trigger>
						<Select.Content
							class="video-editor-theme bg-[var(--video-editor-panel)] text-[var(--video-editor-text)]"
						>
							{#each LOCAL_TTS_ENGINE_OPTIONS as option (option.value)}
								<Select.Item value={option.value}>{engineLabel(option.value)}</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
					<Button
						size="xs"
						variant="ghost"
						class="-ms-1.5 mt-0.5"
						onclick={() => shell.dialogs.openSettings('models')}
						>{m.video_editor_manage_models()}</Button
					>
				</div>

				<div class="grid grid-cols-[1fr_5rem] gap-1">
					<div>
						<label for="local-ai-voice" class="text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_local_ai_voice_label()}
						</label>
						<Select.Root type="single" bind:value={voice} disabled={generating}>
							<Select.Trigger
								size="xs"
								id="local-ai-voice"
								aria-label={m.video_editor_local_ai_voice_label()}
								class="mt-0.5 w-full"
							>
								<span class="truncate"
									>{voiceOptions.find((o) => o.value === voice)?.label ?? voice}</span
								>
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme bg-[var(--video-editor-panel)] text-[var(--video-editor-text)]"
							>
								{#each voiceOptions as option}
									<Select.Item value={option.value}>{option.label}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
					<div>
						<label for="local-ai-speed" class="text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_clip_speed()}
						</label>
						<Slider
							value={speed}
							min={speedRange.min}
							max={speedRange.max}
							step={0.05}
							disabled={generating}
							ariaLabel={m.video_editor_clip_speed()}
							onValueChange={(v) => (speed = v)}
							class="mt-0.5"
						/>
						<span class="block text-center text-xs text-[var(--video-editor-muted)]"
							>{speed.toFixed(2)}×</span
						>
					</div>
				</div>
				{#if engine === 'supertonic'}
					<div>
						<label for="local-ai-language" class="block text-xs text-[var(--video-editor-muted)]">
							{m.common_language()}
						</label>
						<Select.Root type="single" bind:value={language} disabled={generating}>
							<Select.Trigger
								size="xs"
								id="local-ai-language"
								aria-label={m.common_language()}
								class="mt-0.5 w-full"
							>
								<span class="truncate"
									>{transcriptionLanguageUiLabel(language === 'auto' ? '' : language)}</span
								>
							</Select.Trigger>
							<Select.Content
								class="video-editor-theme bg-[var(--video-editor-panel)] text-[var(--video-editor-text)]"
							>
								{#each LOCAL_TTS_LANGUAGE_OPTIONS as option}
									<Select.Item value={option.value}
										>{transcriptionLanguageUiLabel(
											option.value === 'auto' ? '' : option.value
										)}</Select.Item
									>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
				{/if}

				{#if !engineSupported}
					<InlineNotice
						tone="warning"
						size="compact"
						message={m.video_editor_local_ai_webgpu_required()}
					/>
				{/if}
				{#if error}
					<InlineNotice tone="error" size="compact" message={error} />
				{/if}
				{#if downloadNote && engineSupported && !generating}
					<p class="text-xs text-[var(--video-editor-muted)]">{downloadNote}</p>
				{/if}
				{#if generating}
					<LocalWorkProgress
						label={stageLabel(progress?.stage ?? 'preparing')}
						fraction={progress?.progress ?? null}
						receivedBytes={progress?.stage === 'downloading' ? progress.receivedBytes : undefined}
						totalBytes={progress?.stage === 'downloading' ? progress.totalBytes : undefined}
						startedAt={generationStartedAt}
						phase={progress?.stage}
					/>
				{/if}
				<Button
					size="sm"
					class="w-full"
					variant={generating ? 'outline' : 'secondary'}
					disabled={!generating && (!engineSupported || !text.trim())}
					onclick={generating ? cancel : () => void generate()}
				>
					{#if generating}<ProtectedIcon
							icon="loading"
							class="size-3 animate-spin motion-reduce:animate-none"
						/>{/if}
					{generating ? m.video_editor_local_ai_cancel() : m.video_editor_local_ai_generate()}
				</Button>
			</div>

			<div class="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
				{#each generations as generation (generation.id)}
					<article
						class="cursor-grab rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-1.5 active:cursor-grabbing"
						draggable={generation.mediaId !== undefined &&
							!generation.saving &&
							generation.sourceTextItemId === undefined}
						ondragstart={(event) => startPreviewDrag(event, generation)}
						ondragend={clearActiveMediaDrag}
					>
						<div class="mb-1 flex items-center justify-between gap-1">
							<span class="text-xs text-[var(--video-editor-muted)]">
								{m.video_editor_record_seconds({
									seconds: generation.result.duration.toFixed(1)
								})}
							</span>
							<button
								type="button"
								class="rounded p-1 text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
								onclick={() => remove(generation)}
								aria-label={m.video_editor_local_ai_remove_preview()}
							>
								<ThemeIcon role="delete" class="size-3" />
							</button>
						</div>
						<audio class="h-7 w-full" controls preload="metadata" src={generation.url}></audio>
						<div class="mt-1 grid grid-cols-2 gap-1">
							<Button
								size="xs"
								variant="outline"
								disabled={generation.saving || generation.mediaId !== undefined}
								onclick={() => void save(generation, false)}
							>
								{generation.mediaId ? m.image_editor_saved() : m.common_save_to_media()}
							</Button>
							<Button
								size="xs"
								variant="secondary"
								disabled={generation.saving}
								onclick={() => void save(generation, true)}
							>
								<ThemeIcon role="add" class="size-3" />
								{generation.sourceTextItemId
									? m.video_editor_local_ai_add_and_link()
									: m.video_editor_stock_add_playhead()}
							</Button>
						</div>
					</article>
				{/each}
			</div>
		</div>
	{:else if activeTab === 'media'}
		<div class="min-h-0 flex-1 overflow-y-auto p-2">
			{#key workspaceId}
				<GeneratePanel
					{workspaceId}
					compact
					useLabel={m.video_editor_stock_add_playhead()}
					captureFrame={() => saveCurrentFrame(workspaceId)}
					onuse={placeGenerated}
				/>
			{/key}
		</div>
	{:else}
		<div class="min-h-0 flex-1">
			<LocalMusicPanel {projectId} {oninserted} {importProjectAsset} />
		</div>
	{/if}
</div>
