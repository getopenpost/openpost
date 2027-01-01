<!--
	The editor's dialogs. Each module loads when the dialog is first requested
	and then stays mounted, so closing keeps its animation and state.
-->
<script lang="ts">
	import { openFeedback } from '#lib/feedback-label.ts';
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
	import { LazyDialog } from '#lib/video-editor/shell/lazy-dialog.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import type { EmbeddedSubtitleInsertResult } from '#lib/video-editor/media/embedded-subtitle-service.ts';
	import LazyDialogFallback from './lazy-dialog-fallback.svelte';

	const shell = getEditorShell();
	const { dialogs } = shell;
	const projectId = $derived(shell.env.projectId);

	// Fetch shortcut-driven dialogs while the editor is idle so Shift+/ and Mod+,
	// open immediately; all other dialogs download on first open and recover cleanly on failure.
	const settingsPart = new LazyDialog(
		() => import('../editor-settings-dialog.svelte'),
		() => dialogs.settingsOpen,
		{ close: () => (dialogs.settingsOpen = false), prefetchOnIdle: true }
	);
	const shortcutsPart = new LazyDialog(
		() => import('../keyboard-shortcuts-dialog.svelte'),
		() => dialogs.shortcutsOpen,
		{ close: () => (dialogs.shortcutsOpen = false), prefetchOnIdle: true }
	);
	const projectSettingsPart = new LazyDialog(
		() => import('../project-settings-dialog.svelte'),
		() => dialogs.projectSettingsOpen,
		{ close: () => (dialogs.projectSettingsOpen = false) }
	);
	const historyPart = new LazyDialog(
		() => import('../cloud-project-history.svelte'),
		() => dialogs.historyOpen && shell.env.cloudStorage && Boolean(workspaceCtx.currentWorkspace),
		{ close: () => (dialogs.historyOpen = false) }
	);
	const recoveryPart = new LazyDialog(
		() => import('../media-recovery-dialog.svelte'),
		() => mediaRecovery.open,
		{ close: () => mediaRecovery.workOffline() }
	);
	const embeddedSubtitlesPart = new LazyDialog(
		() => import('../embedded-subtitle-picker.svelte'),
		() => dialogs.embeddedSubtitlesOpen,
		{ close: () => (dialogs.embeddedSubtitlesOpen = false) }
	);
	const recordingPart = new LazyDialog(
		() => import('../recording-dialog.svelte'),
		() => dialogs.recordingOpen,
		{ close: () => (dialogs.recordingOpen = false) }
	);
	const findClipsPart = new LazyDialog(
		() => import('../find-clips-sheet.svelte'),
		() => dialogs.findClipsOpen,
		{ close: () => (dialogs.findClipsOpen = false) }
	);
	const unsupportedAudioPart = new LazyDialog(
		() => import('../unsupported-audio-import-dialog.svelte'),
		() => dialogs.unsupportedAudioRequest !== null,
		{ close: () => dialogs.resolveUnsupportedAudioDecision('cancel') }
	);
	const feedbackPart = new LazyDialog(
		() => import('#lib/components/feedback-dialog.svelte'),
		() => ui.isFeedbackOpen,
		{ close: () => ui.closeFeedback() }
	);

	const lazyParts = [
		settingsPart,
		shortcutsPart,
		projectSettingsPart,
		historyPart,
		recoveryPart,
		embeddedSubtitlesPart,
		recordingPart,
		findClipsPart,
		unsupportedAudioPart,
		feedbackPart
	];
	const activeFallback = $derived(lazyParts.find((part) => part.fallbackOpen) ?? null);

	// The feedback dialog owns its shortcut once loaded; this loads it.
	function onFeedbackShortcut(event: KeyboardEvent) {
		if (feedbackPart.component || !isFeedbackShortcut(event)) return;
		event.preventDefault();
		openFeedback();
	}

	function onSubtitlesInserted(result: EmbeddedSubtitleInsertResult): void {
		if (result.itemIds.length === 0) {
			showToast(m.video_editor_subtitle_outside_clips(), 'error');
			return;
		}
		editorSession.scheduleAutosave();
		showToast(m.video_editor_subtitle_inserted({ count: result.cueCount }), 'success');
	}
</script>

{#if settingsPart.component}
	<settingsPart.component bind:open={dialogs.settingsOpen} bind:section={dialogs.settingsSection} />
{/if}

{#if shortcutsPart.component}
	<shortcutsPart.component bind:open={dialogs.shortcutsOpen} />
{/if}

{#if projectSettingsPart.component}
	<projectSettingsPart.component
		bind:open={dialogs.projectSettingsOpen}
		target={{ kind: 'open' }}
		onsaved={shell.scheduleAutosave}
	/>
{/if}

{#if historyPart.component && shell.env.cloudStorage && workspaceCtx.currentWorkspace}
	<historyPart.component
		bind:open={dialogs.historyOpen}
		localCopy={editorSession.localConflict}
		{projectId}
		workspaceId={workspaceCtx.currentWorkspace.id}
		onreload={() => editorSession.load(projectId, workspaceCtx.currentWorkspace?.id ?? '')}
	/>
{/if}

{#if recoveryPart.component}
	<recoveryPart.component onedit={shell.scheduleAutosave} />
{/if}

{#if embeddedSubtitlesPart.component}
	<embeddedSubtitlesPart.component
		media={dialogs.embeddedSubtitleMedia}
		bind:open={dialogs.embeddedSubtitlesOpen}
		canvasWidth={sequenceStore.activeWidth}
		canvasHeight={sequenceStore.activeHeight}
		oninsert={onSubtitlesInserted}
	/>
{/if}

{#if recordingPart.component}
	<recordingPart.component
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
{/if}

{#if findClipsPart.component}
	<findClipsPart.component media={dialogs.findClipsMedia} bind:open={dialogs.findClipsOpen} />
{/if}

{#if unsupportedAudioPart.component}
	<unsupportedAudioPart.component
		open={dialogs.unsupportedAudioRequest !== null}
		fileName={dialogs.unsupportedAudioRequest?.fileName ?? ''}
		codec={dialogs.unsupportedAudioRequest?.codec ?? ''}
		ondecision={(decision) => dialogs.resolveUnsupportedAudioDecision(decision)}
	/>
{/if}

<svelte:window onkeydown={onFeedbackShortcut} />

{#if feedbackPart.component}
	<feedbackPart.component />
{/if}

{#if activeFallback}
	<LazyDialogFallback
		open={activeFallback.fallbackOpen}
		loading={activeFallback.loading}
		error={activeFallback.error}
		onretry={() => activeFallback.retry()}
		ondismiss={() => activeFallback.dismiss()}
	/>
{/if}
