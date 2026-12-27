<!--
	The editor's dialogs. Each module loads when the dialog is first requested
	and then stays mounted, so closing keeps its animation and state.
-->
<script lang="ts">
	import { openFeedback } from '#lib/feedback-label.ts';
	import { onMount } from 'svelte';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { isFeedbackShortcut } from '#lib/shortcuts.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { createCloudRecordingImportRuntime } from '#lib/video-editor/cloud/cloud-recording.ts';
	import { CloudVideoProjectRepository } from '#lib/video-editor/cloud/project-repository.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { mediaRecovery } from '#lib/video-editor/media/media-recovery.svelte.ts';
	import type { Project } from '#lib/video-editor/project/types.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import type { EmbeddedSubtitleInsertResult } from '#lib/video-editor/media/embedded-subtitle-service.ts';

	const shell = getEditorShell();
	const { dialogs } = shell;
	const projectId = $derived(shell.env.projectId);
	// Dialogs opened by other stores load on their first open and stay mounted.
	let recoveryLoaded = false;
	let feedbackLoaded = false;
	const recoveryRequested = $derived((recoveryLoaded ||= mediaRecovery.open));
	const feedbackRequested = $derived((feedbackLoaded ||= ui.isFeedbackOpen));

	// The feedback dialog owns its shortcut once loaded; this loads it.
	function onFeedbackShortcut(event: KeyboardEvent) {
		if (!isFeedbackShortcut(event)) return;
		event.preventDefault();
		openFeedback();
	}

	// Fetch the dialogs opened from shortcuts while the editor is idle, so
	// Shift+/ and Mod+, open at once instead of after a module load.
	onMount(() => {
		const prefetch = () => {
			void import('../keyboard-shortcuts-dialog.svelte');
			void import('../editor-settings-dialog.svelte');
		};
		if (!globalThis.requestIdleCallback) {
			const id = setTimeout(prefetch, 2000);
			return () => clearTimeout(id);
		}
		const id = globalThis.requestIdleCallback(prefetch, { timeout: 5000 });
		return () => globalThis.cancelIdleCallback(id);
	});

	function onSubtitlesInserted(result: EmbeddedSubtitleInsertResult): void {
		if (result.itemIds.length === 0) {
			showToast(m.video_editor_subtitle_outside_clips(), 'error');
			return;
		}
		editorSession.scheduleAutosave();
		showToast(m.video_editor_subtitle_inserted({ count: result.cueCount }), 'success');
	}
</script>

{#if dialogs.loaded('settings')}
	{#await import('../editor-settings-dialog.svelte') then { default: EditorSettingsDialog }}
		<EditorSettingsDialog bind:open={dialogs.settingsOpen} bind:section={dialogs.settingsSection} />
	{/await}
{/if}

{#if dialogs.loaded('shortcuts')}
	{#await import('../keyboard-shortcuts-dialog.svelte') then { default: KeyboardShortcutsDialog }}
		<KeyboardShortcutsDialog bind:open={dialogs.shortcutsOpen} />
	{/await}
{/if}

{#if dialogs.loaded('projectSettings')}
	{#await import('../project-settings-dialog.svelte') then { default: ProjectSettingsDialog }}
		<ProjectSettingsDialog
			bind:open={dialogs.projectSettingsOpen}
			target={{ kind: 'open' }}
			onsaved={shell.scheduleAutosave}
		/>
	{/await}
{/if}

{#if dialogs.loaded('history') && shell.env.cloudStorage && workspaceCtx.currentWorkspace}
	{#await import('../cloud-project-history.svelte') then { default: CloudProjectHistory }}
		<CloudProjectHistory
			bind:open={dialogs.historyOpen}
			{projectId}
			workspaceId={workspaceCtx.currentWorkspace.id}
			onreload={() => editorSession.load(projectId, workspaceCtx.currentWorkspace?.id ?? '')}
		/>
	{/await}
{/if}

{#if recoveryRequested}
	{#await import('../media-recovery-dialog.svelte') then { default: MediaRecoveryDialog }}
		<MediaRecoveryDialog onedit={shell.scheduleAutosave} />
	{/await}
{/if}

{#if dialogs.loaded('embeddedSubtitles')}
	{#await import('../embedded-subtitle-picker.svelte') then { default: EmbeddedSubtitlePicker }}
		<EmbeddedSubtitlePicker
			media={dialogs.embeddedSubtitleMedia}
			bind:open={dialogs.embeddedSubtitlesOpen}
			canvasWidth={sequenceStore.activeWidth}
			canvasHeight={sequenceStore.activeHeight}
			oninsert={onSubtitlesInserted}
		/>
	{/await}
{/if}

{#if dialogs.loaded('recording')}
	{#await import('../recording-dialog.svelte') then { default: RecordingDialog }}
		<RecordingDialog
			open={dialogs.recordingOpen}
			{projectId}
			importRuntime={shell.env.cloudStorage && workspaceCtx.currentWorkspace
				? createCloudRecordingImportRuntime(
						new CloudVideoProjectRepository<Project>(workspaceCtx.currentWorkspace.id)
					)
				: undefined}
			onopenchange={(open) => (dialogs.recordingOpen = open)}
			oninserted={shell.onRecordingInserted}
		/>
	{/await}
{/if}

{#if dialogs.loaded('findClips')}
	{#await import('../find-clips-sheet.svelte') then { default: FindClipsSheet }}
		<FindClipsSheet media={dialogs.findClipsMedia} bind:open={dialogs.findClipsOpen} />
	{/await}
{/if}

{#if dialogs.loaded('unsupportedAudio')}
	{#await import('../unsupported-audio-import-dialog.svelte') then { default: UnsupportedAudioImportDialog }}
		<UnsupportedAudioImportDialog
			open={dialogs.unsupportedAudioRequest !== null}
			fileName={dialogs.unsupportedAudioRequest?.fileName ?? ''}
			codec={dialogs.unsupportedAudioRequest?.codec ?? ''}
			ondecision={(decision) => dialogs.resolveUnsupportedAudioDecision(decision)}
		/>
	{/await}
{/if}

<svelte:window onkeydown={onFeedbackShortcut} />

{#if feedbackRequested}
	{#await import('#lib/components/feedback-dialog.svelte') then { default: FeedbackDialog }}
		<FeedbackDialog />
	{/await}
{/if}
