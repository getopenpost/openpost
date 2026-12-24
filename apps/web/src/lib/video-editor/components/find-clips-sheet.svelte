<!--
	"Find clips…" on a media item: a side sheet that transcribes the media when
	needed, then reviews suggested clips and adds the chosen ones as sequences
	in this project or as separate projects.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Button } from '@openpost/ui/components/button';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { editorSession } from '../editor.svelte';
	import { editorCommands } from '../commands/registry';
	import { resolveMediaBlob } from '../media/resolve-media-blob';
	import { editorSettings } from '../settings/editor-settings.svelte';
	import { createRangeSequence } from '../timeline/actions/source-ranges';
	import {
		captureSourceTranscriptStorage,
		getSourceTranscript,
		saveSourceTranscript
	} from '../workspace-fs/source-transcripts';
	import { getEditorShell } from '../shell/editor-shell.svelte';
	import type { FindClipsSource } from '../repurpose/find-clips-source';
	import type { FindClipsContext, FindClipsResult } from '../repurpose/find-clips-review.svelte';
	import FindClipsPanel from './find-clips-panel.svelte';

	let { media, open = $bindable(false) }: { media: MediaMetadata | null; open?: boolean } =
		$props();

	const shell = getEditorShell();
	const workspaceId = $derived(shell.env.cloudStorage ? shell.env.workspaceId : undefined);
	let source = $state.raw<FindClipsSource | null>(null);
	let phase = $state<'loading' | 'transcribe' | 'transcribing' | 'ready' | 'error'>('loading');
	let error = $state('');
	let mode = $state<'sequence' | 'project'>('sequence');
	let loadedFor = '';

	async function load(target: MediaMetadata): Promise<void> {
		phase = 'loading';
		error = '';
		source = null;
		try {
			const blob = await resolveMediaBlob(target);
			const file = new File([blob], target.fileName, { type: target.mimeType || blob.type });
			const transcript = await getSourceTranscript(
				target.id,
				captureSourceTranscriptStorage(workspaceId ?? '')
			).catch(() => null);
			source = {
				id: target.id,
				name: target.fileName,
				size: target.fileSize,
				lastModified: target.fileLastModified,
				contentHash: target.contentHash,
				duration: target.duration,
				hasVideo: !target.tags.includes('audio'),
				file,
				transcript: transcript?.words.length
					? {
							audioTrackIndex: 0,
							words: transcript.words.map((word) => ({
								text: word.text,
								start: word.startSeconds,
								end: word.endSeconds
							}))
						}
					: undefined
			};
			phase = source.transcript ? 'ready' : 'transcribe';
		} catch (cause) {
			phase = 'error';
			error = toUserMessage(cause, m.repurpose_source_missing());
		}
	}

	$effect(() => {
		if (!open || !media || loadedFor === media.id) return;
		loadedFor = media.id;
		void load(media);
	});

	async function transcribe(): Promise<void> {
		if (!media || !source?.file) return;
		phase = 'transcribing';
		try {
			const { transcribeSource } = await import('../transcript/transcribe-action');
			const selection = {
				model: editorSettings.defaultTranscriptionModel,
				language: editorSettings.defaultTranscriptionLanguage || undefined,
				quantization: editorSettings.defaultTranscriptionQuantization
			};
			const words = await transcribeSource(source.file, selection);
			await saveSourceTranscript({
				media,
				selection,
				resolvedModel: selection.model,
				words,
				storage: captureSourceTranscriptStorage(workspaceId ?? '')
			});
			loadedFor = '';
			await load(media);
		} catch (cause) {
			phase = 'error';
			error = toUserMessage(cause, m.video_editor_transcribe_failed());
		}
	}

	const create: FindClipsContext['create'] = async ({ choices, signal, onProgress, onCreated }) => {
		if (!media || !source?.file) return;
		const total = choices.length;
		for (const [index, choice] of choices.entries()) {
			signal.throwIfAborted();
			onProgress({ completed: index, total, fraction: index / total });
			const range = { start: choice.start, end: choice.end, name: choice.title };
			if (mode === 'sequence') {
				const id = createRangeSequence(choice.title, media, range);
				editorSession.scheduleAutosave();
				onCreated({ candidateId: choice.id, kind: 'sequence', id, name: choice.title });
			} else {
				const { createSeededProject } = await import('../project/seed-project');
				const result = await createSeededProject(
					{ name: choice.title, sources: [{ file: source.file, ranges: [range] }], signal },
					workspaceId
				);
				onCreated({
					candidateId: choice.id,
					kind: 'project',
					id: result.projectId,
					name: choice.title
				});
			}
		}
		onProgress({ completed: total, total, fraction: 1 });
	};

	const context = $derived<FindClipsContext | null>(
		source && workspaceId !== undefined && $auth.user
			? {
					actorId: $auth.user.id,
					workspaceId,
					projectId: shell.env.projectId,
					source,
					storage: 'cloud',
					create
				}
			: null
	);

	function openResult(result: FindClipsResult): void {
		if (result.kind === 'sequence') {
			open = false;
			void editorCommands.invoke('sequence.open', { compositionId: result.id });
			return;
		}
		void goto(resolveAppPath(`/video-editor/${result.id}${workspaceId ? '?storage=cloud' : ''}`));
	}
</script>

<Sheet.Root bind:open>
	<Sheet.Content
		side="right"
		class="video-editor-theme w-full gap-0 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] data-[side=right]:w-full data-[side=right]:sm:max-w-md"
		data-density="editor"
		data-find-clips
	>
		<Sheet.Header class="border-b border-[var(--video-editor-border)] px-4 py-3 pe-12">
			<Sheet.Title class="text-base">{m.repurpose_title()}</Sheet.Title>
			{#if media}
				<Sheet.Description class="truncate text-[var(--video-editor-muted)]">
					{media.fileName}
				</Sheet.Description>
			{/if}
		</Sheet.Header>
		<div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
			{#if workspaceId === undefined}
				<InlineNotice tone="info" message={m.video_editor_find_clips_needs_workspace()} />
			{:else if phase === 'loading'}
				<p role="status" class="text-sm text-[var(--video-editor-muted)]">{m.common_loading()}</p>
			{:else if phase === 'error'}
				<InlineNotice tone="error" message={error} />
			{:else if phase === 'transcribe' || phase === 'transcribing'}
				<p class="text-sm">{m.repurpose_transcribe_hint()}</p>
				<Button disabled={phase === 'transcribing'} onclick={() => void transcribe()}>
					{phase === 'transcribing'
						? m.video_editor_transcribing()
						: m.video_editor_speech_transcribe()}
				</Button>
			{:else if context}
				<SegmentedControl
					label={m.video_editor_find_clips_destination()}
					value={mode}
					options={[
						{ value: 'sequence', label: m.video_editor_find_clips_as_sequences() },
						{ value: 'project', label: m.video_editor_find_clips_as_projects() }
					]}
					onchange={(value) => (mode = value)}
				/>
				{#key `${context.source.id}:${context.source.transcript?.words.length ?? 0}`}
					<FindClipsPanel {context} onopen={openResult} />
				{/key}
			{/if}
		</div>
	</Sheet.Content>
</Sheet.Root>
