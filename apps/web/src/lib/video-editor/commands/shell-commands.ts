/*
 * Editor commands that act on the open editor shell: project, dialogs,
 * workspaces, layout and long-running clip tasks.
 */
import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
import { z } from 'zod';

import { m } from '#lib/paraglide/messages.js';

import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { reviewStore } from '../review/review-store.svelte';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { resolveProjectMediaRef } from '../media/resolve-media-ref';
import { replaceClipMedia } from '../timeline/actions/replace-clip-media';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { renameSequence } from '../sequences/sequence-actions';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { EditorShell } from '../shell/editor-shell.svelte';
import { LAYOUT_PRESETS } from '../shell/panel-sizing';
import { editorWorkspace } from '../workspaces/editor-workspace.svelte';
import { speechPanel } from '../transcript/speech-workflow.svelte';
import { shortcutCommandLabels as labels } from './shortcut-labels';
import { commandFailure, defineEditorCommand } from './types';

const noArgs = z.object({});
const itemArgs = z.object({
	itemId: z.string().min(1).optional().describe('Target timeline clip id')
});

function selectedItem(itemId: string | undefined): string | null {
	return itemId ?? editorSelection.itemId;
}

function needsItem(itemId: string | undefined): true | string {
	return selectedItem(itemId) !== null || m.video_editor_command_reason_select_clip();
}

function replaceClip(itemId: string, reference: string) {
	const found = resolveProjectMediaRef(reference);
	if (!found.media) return commandFailure('missing', found.problem);
	const updated = replaceClipMedia(itemId, found.media);
	if (!updated) return commandFailure('rejected', m.video_editor_clip_replace_refused());
	return { ok: true as const, changed: true, updated };
}

function ok() {
	return { ok: true as const };
}

export function createShellCommands(shell: EditorShell) {
	const { layout, dialogs, tasks } = shell;
	const workspace = (id: 'edit' | 'color', shortcut: 'WORKSPACE_EDIT' | 'WORKSPACE_COLOR') =>
		defineEditorCommand({
			id: `workspace.${id}`,
			agent: false,
			label: labels[shortcut],
			scope: 'global',
			shortcuts: [shortcut],
			args: noArgs,
			run: () => {
				shell.changeWorkspace(id);
				return ok();
			}
		});

	return [
		defineEditorCommand({
			id: 'review.compose',
			agent: false,
			label: m.people_note_add,
			scope: 'global',
			keys: ['n'],
			keywords: ['review', 'feedback', 'comment'],
			args: noArgs,
			enabled: () =>
				(shell.env.project !== null && !editorSession.quickTrim) ||
				m.video_editor_command_reason_unavailable(),
			run: () => {
				shell.changeWorkspace('edit');
				reviewStore.holdMoment();
				reviewStore.drawing = false;
				reviewStore.selectedId = null;
				reviewStore.focusComposer = true;
				layout.showLeftPanel('notes');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.save',
			label: labels.SAVE,
			scope: 'global',
			description:
				'Save pending changes to the open project now and wait until the write finishes. Use before closing the editor or handing off so no edits stay unsaved. Returns saved and save_state.',
			keywords: ['save', 'persist', 'flush', 'disk', 'write'],
			exclusive: true,
			shortcuts: ['SAVE'],
			allowControls: true,
			args: noArgs,
			run: async (ctx) => {
				if (ctx.source !== 'agent') {
					shell.save();
					return ok();
				}
				if (!editorSession.project)
					return commandFailure('unavailable', m.video_editor_command_reason_unavailable());
				await editorSession.saveNow();
				if (editorSession.saveError) {
					return commandFailure('save-failed', editorSession.saveError);
				}
				return {
					ok: true as const,
					changed: false,
					saved: true,
					save_state: 'saved' as const
				};
			}
		}),
		defineEditorCommand({
			id: 'project.rename',
			label: m.common_rename,
			scope: 'global',
			description:
				'Rename the open video project to name (1 to 200 chars). Omitting name starts inline renaming in the UI header; does not move clips.',
			keywords: ['title', 'name', 'video project'],
			args: z.object({
				name: z.string().trim().min(1).max(200).optional().describe('New project name')
			}),
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: (_ctx, args) => {
				if (args.name === undefined) shell.renaming = true;
				else editorSession.renameProject(args.name);
				return { ok: true as const, changed: args.name !== undefined };
			}
		}),
		defineEditorCommand({
			id: 'project.settings',
			agent: false,
			label: m.video_editor_menu_project_settings,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				dialogs.openProjectSettings();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.duplicate',
			agent: false,
			label: m.video_editor_menu_duplicate,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: async () => {
				await shell.duplicate();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.exportFile',
			agent: false,
			label: m.video_editor_menu_export_file,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				void shell.exportProjectFile();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.export',
			agent: false,
			label: labels.EXPORT,
			scope: 'global',
			shortcuts: ['EXPORT'],
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				// Quick trim exports straight away when the trim copies cleanly.
				if (shell.layout.quickTrim) void shell.exportInstantly();
				else dialogs.openExport();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.exportOptions',
			agent: false,
			label: m.video_editor_export_options,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				dialogs.openExport();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.sendToOpenPost',
			agent: false,
			label: m.video_editor_send_to_openpost,
			scope: 'global',
			args: noArgs,
			enabled: () =>
				(timelineStore.items.length > 0 && shell.env.workspaceId !== undefined) ||
				m.video_editor_command_reason_unavailable(),
			run: () => {
				// One path to a post: the export dialog with its settings, then the upload.
				dialogs.openExport('post');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.history',
			agent: false,
			label: m.common_version_history,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.cloudStorage || m.video_editor_command_reason_cloud_only(),
			run: () => {
				dialogs.openHistory();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'editor.settings',
			agent: false,
			label: labels.OPEN_SETTINGS,
			scope: 'global',
			shortcuts: ['OPEN_SETTINGS'],
			args: noArgs,
			run: () => {
				dialogs.openSettings();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'editor.shortcuts',
			agent: false,
			label: labels.SHOW_SHORTCUTS,
			scope: 'global',
			shortcuts: ['SHOW_SHORTCUTS'],
			args: noArgs,
			run: () => {
				dialogs.openShortcuts();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'editor.feedback',
			agent: false,
			label: feedbackLabel,
			scope: 'global',
			args: noArgs,
			run: () => {
				openFeedback();
				return ok();
			}
		}),
		workspace('edit', 'WORKSPACE_EDIT'),
		workspace('color', 'WORKSPACE_COLOR'),
		defineEditorCommand({
			id: 'workspace.exitPage',
			palette: false,
			agent: false,
			label: m.video_editor_back_to_edit,
			scope: 'global',
			keys: ['escape'],
			target: 'text',
			args: noArgs,
			// Escape leaves the Color page when nothing closer handles it.
			enabled: () =>
				(editorWorkspace.current !== 'edit' && !dialogs.modalOpen) ||
				m.video_editor_command_reason_unavailable(),
			run: () => {
				shell.changeWorkspace('edit');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.exitTheater',
			palette: false,
			agent: false,
			label: labels.TOGGLE_THEATER_MODE,
			scope: 'global',
			keys: ['escape'],
			target: 'text',
			args: noArgs,
			// Escape leaves theater mode first and restores the persisted sidebar
			// layout. Text entry keeps its own Escape behavior, and open dialogs win.
			enabled: () =>
				(layout.theaterActive && !dialogs.modalOpen) || m.video_editor_command_reason_unavailable(),
			run: () => {
				layout.setTheaterMode(false);
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.toggleTheater',
			agent: false,
			label: labels.TOGGLE_THEATER_MODE,
			scope: 'global',
			shortcuts: ['TOGGLE_THEATER_MODE'],
			args: noArgs,
			run: () => {
				layout.setTheaterMode(!layout.theaterMode);
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.toggleLeftSidebar',
			agent: false,
			label: labels.TOGGLE_LEFT_SIDEBAR,
			scope: 'global',
			shortcuts: ['TOGGLE_LEFT_SIDEBAR'],
			args: noArgs,
			run: () => {
				layout.toggleLeftSidebar();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.toggleRightSidebar',
			agent: false,
			label: labels.TOGGLE_RIGHT_SIDEBAR,
			scope: 'global',
			shortcuts: ['TOGGLE_RIGHT_SIDEBAR'],
			args: noArgs,
			run: () => {
				layout.toggleRightSidebar();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.expandLeftColumn',
			agent: false,
			label: labels.EXPAND_LEFT_SIDEBAR,
			scope: 'global',
			shortcuts: ['EXPAND_LEFT_SIDEBAR'],
			args: noArgs,
			run: () => {
				layout.toggleFullColumn('left');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.expandRightColumn',
			agent: false,
			label: labels.EXPAND_RIGHT_SIDEBAR,
			scope: 'global',
			shortcuts: ['EXPAND_RIGHT_SIDEBAR'],
			args: noArgs,
			run: () => {
				layout.toggleFullColumn('right');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.layoutPreset',
			agent: false,
			label: m.video_editor_menu_layout_presets,
			scope: 'global',
			args: z.object({ preset: z.enum(LAYOUT_PRESETS) }),
			run: (_ctx, args) => {
				layout.applyLayoutPreset(args.preset);
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.resetLayout',
			agent: false,
			label: m.video_editor_menu_reset_layout,
			scope: 'global',
			args: noArgs,
			run: () => {
				layout.resetLayout();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'media.openSceneBrowser',
			agent: false,
			label: labels.OPEN_SCENE_BROWSER,
			scope: 'global',
			shortcuts: ['OPEN_SCENE_BROWSER'],
			phase: 'capture',
			target: 'text',
			args: noArgs,
			run: () => {
				layout.openSceneBrowser();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'media.import',
			agent: false,
			label: m.video_editor_import_media,
			scope: 'global',
			args: z.object({ place: z.boolean().optional() }),
			run: async (_ctx, args) => {
				try {
					await shell.imports.importFromPicker(args);
					return ok();
				} catch (error) {
					if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
					return commandFailure(
						'failed',
						toUserMessage(error, m.video_editor_media_import_failed())
					);
				}
			}
		}),
		defineEditorCommand({
			id: 'media.importFolderPicker',
			agent: false,
			label: m.video_editor_saved_exports_folder,
			scope: 'global',
			args: z.object({ place: z.boolean().optional() }),
			run: async (_ctx, args) => {
				try {
					await shell.imports.importFromFolderPicker(args);
					return ok();
				} catch (error) {
					if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
					return commandFailure(
						'failed',
						toUserMessage(error, m.video_editor_media_import_failed())
					);
				}
			}
		}),
		defineEditorCommand({
			id: 'media.importWorkspace',
			label: m.video_editor_import_media,
			scope: 'global',
			description:
				'Import 1 to 20 Workspace Media assets (ids from list_media) into the project media library, reusing earlier imports. Returns mediaIds in the same order; place them with timeline.place, timeline.assemble or media.insert.',
			keywords: ['library', 'add media', 'import', 'workspace', 'assets'],
			exclusive: true,
			args: z.object({
				workspaceMediaIds: z
					.array(z.string().min(1))
					.min(1)
					.max(20)
					.describe('Workspace Media ids from list_media')
			}),
			enabled: () =>
				shell.env.workspaceId !== undefined || m.video_editor_command_reason_unavailable(),
			run: async (_ctx, args) => {
				const mediaIds: string[] = [];
				try {
					for (const id of args.workspaceMediaIds) {
						const media = await shell.imports.importWorkspaceMedia(id);
						if (!media) return commandFailure('project_changed', 'The open project changed');
						mediaIds.push(media.id);
					}
				} catch (error) {
					return commandFailure(
						'failed',
						toUserMessage(error, m.video_editor_source_import_failed())
					);
				}
				return { ok: true as const, mediaIds, changed: true };
			}
		}),
		defineEditorCommand({
			id: 'media.record',
			agent: false,
			label: m.video_editor_record,
			scope: 'global',
			args: noArgs,
			run: () => {
				dialogs.openRecording();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'sequence.create',
			label: m.video_editor_new_sequence,
			scope: 'timeline',
			description:
				'Create a new empty timeline sequence with optional name and switch to it. Returns sequenceId; later batches edit the new sequence.',
			keywords: ['new', 'timeline', 'version', 'composition', 'tab'],
			exclusive: true,
			args: z.object({ name: z.string().trim().min(1).max(200).optional() }),
			run: (_ctx, args) => {
				const sequenceId = shell.createSequence(args.name);
				return { ok: true as const, sequenceId };
			}
		}),
		defineEditorCommand({
			id: 'sequence.duplicate',
			label: m.common_duplicate,
			scope: 'timeline',
			description:
				'Duplicate sequenceId (defaults to the open sequence, the main timeline included) with optional name and open the copy, for example to make a vertical version. Returns the new sequenceId; later batches edit it.',
			keywords: ['copy', 'clone', 'version', 'backup', 'timeline'],
			exclusive: true,
			args: z.object({
				sequenceId: z
					.string()
					.min(1)
					.optional()
					.describe('Sequence id to copy; defaults to open sequence'),
				name: z
					.string()
					.trim()
					.min(1)
					.max(200)
					.optional()
					.describe('Name for the duplicated sequence')
			}),
			run: (_ctx, args) => {
				const sequenceId = shell.duplicateSequence(args.sequenceId, args.name);
				return sequenceId
					? { ok: true as const, sequenceId }
					: commandFailure('missing', m.video_editor_command_reason_unavailable());
			}
		}),
		defineEditorCommand({
			id: 'sequence.switch',
			label: m.video_editor_sequence_open,
			scope: 'timeline',
			description:
				'Switch the active timeline to sequenceId, or pass null for the main sequence. Later batches edit the newly shown sequence.',
			keywords: ['open', 'select', 'timeline', 'tab', 'main sequence'],
			exclusive: true,
			args: z.object({
				sequenceId: z
					.string()
					.min(1)
					.nullable()
					.describe('Sequence id, or null for the main sequence')
			}),
			run: (_ctx, args) =>
				shell.showSequence(args.sequenceId)
					? ok()
					: commandFailure('missing', m.video_editor_command_reason_unavailable())
		}),
		defineEditorCommand({
			id: 'sequence.rename',
			label: m.common_rename,
			scope: 'timeline',
			description:
				'Rename an existing sequence by sequenceId to name. Does not switch sequences or move clips.',
			keywords: ['title', 'label', 'timeline'],
			args: z.object({
				sequenceId: z.string().min(1),
				name: z.string().min(1)
			}),
			run: (_ctx, args) =>
				renameSequence(args.sequenceId, args.name)
					? { ok: true as const, changed: true }
					: commandFailure('unchanged', m.video_editor_command_reason_unavailable(), {
							silent: true
						})
		}),
		defineEditorCommand({
			id: 'sequence.close',
			agent: false,
			label: m.video_editor_sequence_close,
			scope: 'timeline',
			args: z.object({ sequenceId: z.string().min(1) }),
			run: (_ctx, args) => {
				if (sequenceStore.activeSequenceId === args.sequenceId) shell.showSequence(null);
				sequenceStore.closeTab(args.sequenceId);
				return { ok: true as const, changed: true };
			}
		}),
		defineEditorCommand({
			id: 'sequence.open',
			label: m.video_editor_sequence_open,
			scope: 'timeline',
			description:
				'Open a nested sequence or template (compositionId) as an editable timeline tab so later batches edit its contents. Use sequence.switch with null to return to the main sequence.',
			keywords: ['enter', 'nested', 'composition', 'template', 'edit inside'],
			exclusive: true,
			args: z.object({
				compositionId: z.string().min(1).describe('Nested sequence or template id to open')
			}),
			// Opening promotes the sequence to a tab, which the project saves.
			run: (_ctx, args) =>
				shell.openSequence(args.compositionId)
					? { ok: true as const, changed: true }
					: commandFailure('missing', m.video_editor_command_reason_unavailable())
		}),
		defineEditorCommand({
			id: 'sequence.returnToParent',
			label: m.video_editor_sequence_back,
			scope: 'timeline',
			description:
				'Switch back from an opened nested sequence to its parent sequence. Fails if the active sequence has no parent; use sequence.switch for any specific sequence.',
			keywords: ['back', 'exit nested', 'parent', 'up', 'composition'],
			exclusive: true,
			args: noArgs,
			enabled: () =>
				shell.parentSequenceIds.length > 0 || m.video_editor_command_reason_unavailable(),
			run: () =>
				shell.returnToParentSequence()
					? ok()
					: commandFailure('missing', m.video_editor_command_reason_unavailable())
		}),
		defineEditorCommand({
			id: 'speech.openPanel',
			agent: false,
			label: m.video_editor_speech_edit,
			scope: 'global',
			args: z.object({ itemIds: z.array(z.string().min(1)).min(1).optional() }),
			run: (_ctx, args) => {
				if (args.itemIds) {
					editorSelection.selectItems(args.itemIds);
					speechPanel.scope = 'clip';
				}
				layout.showLeftPanel('speech');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'clip.freezeFrame',
			exclusive: true,
			label: labels.FREEZE_FRAME,
			scope: 'timeline',
			description:
				'Capture frame (default playhead) of video clip itemId into a 2-second still image inserted there, splitting the clip and rippling later clips right. Returns the new itemId.',
			keywords: ['still', 'pause', 'hold frame', 'snapshot', 'stop motion'],
			shortcuts: ['FREEZE_FRAME'],
			args: itemArgs.extend({
				frame: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe('Sequence frame to freeze; defaults to playhead')
			}),
			enabled: (_ctx, args) => {
				if (tasks.freezingItemId) return m.video_editor_command_reason_busy();
				return needsItem(args.itemId);
			},
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.freezeFrame(itemId, args.frame);
			}
		}),
		defineEditorCommand({
			id: 'clip.replaceMedia',
			label: m.video_editor_clip_replace_media,
			scope: 'timeline',
			description:
				'Play other media (mediaId) in clip itemId from its start; any visual kind (image, video, lottie) can replace any other, audio stays audio. Keeps place, look, effects, animation, fades, transitions and hidden areas; shortens only if new media is shorter. Returns updated ids.',
			keywords: ['swap', 'change file', 'new recording', 'template', 'reuse', 'next video'],
			args: itemArgs.extend({
				mediaId: z
					.string()
					.min(1)
					.optional()
					.describe('What to play: file name, folder path or media id; required')
			}),
			enabled: (_ctx, args) => needsItem(args.itemId),
			// Only the file picker waits, so an agent can replace many clips in one batch.
			run: (ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				if (args.mediaId) return replaceClip(itemId, args.mediaId);
				if (ctx.source === 'agent')
					return commandFailure('missing', 'Pass mediaId, the project media to play');
				return shell.imports.importFromPicker().then(
					([mediaId]) =>
						mediaId
							? replaceClip(itemId, mediaId)
							: commandFailure('aborted', 'aborted', { silent: true }),
					(error) =>
						isAbortError(error)
							? commandFailure('aborted', 'aborted', { silent: true })
							: commandFailure('failed', toUserMessage(error, m.video_editor_media_import_failed()))
				);
			}
		}),
		defineEditorCommand({
			id: 'clip.splitScenes',
			exclusive: true,
			label: m.video_editor_scene_split,
			scope: 'timeline',
			description:
				'Detect visual scene cuts in video clip itemId and split it into separate clips at every cut without moving later clips. Returns cuts count.',
			keywords: ['scene detection', 'auto split', 'shot changes', 'cut scenes'],
			args: itemArgs,
			enabled: (_ctx, args) => needsItem(args.itemId),
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.splitScenes(itemId);
			}
		}),
		...(
			[
				[
					'clip.cleanVoice',
					'clean-voice',
					m.video_editor_enhance_clean_voice,
					'Apply one-click voice cleanup (Enhance voice preset) to itemIds. Later clips do not move; use audio.enhanceVoice to set a custom strength or turn it off.',
					['enhance voice', 'vocal', 'speech', 'clarity', 'podcast', 'audio'],
					'audio.enhanceVoice'
				],
				[
					'clip.removeNoise',
					'remove-noise',
					m.video_editor_enhance_remove_noise,
					'Turn on default background noise reduction for itemIds. Later clips do not move; use audio.noiseReduction to choose amount (0 to 100) or turn it off.',
					['denoise', 'hiss', 'hum', 'clean audio', 'background noise'],
					'audio.noiseReduction'
				],
				[
					'clip.upscale',
					'upscale',
					m.video_editor_enhance_upscale,
					'Render 2x upscaled copies for every video clip in itemIds as one cancellable job with progress and replace each clip in place. Returns updated ids and per-clip results; other clips do not move.',
					['super resolution', 'hd', '4k', 'sharpen', 'enhance video', 'quality'],
					undefined
				],
				[
					'clip.smoothMotion',
					'smooth-motion',
					m.video_editor_enhance_smooth_motion,
					'Render frame-interpolated copies (at least 2x fps) for every video clip in itemIds as one cancellable job with progress and replace each clip in place. Returns updated ids and per-clip results; other clips do not move.',
					['frame interpolation', 'optical flow', 'slow motion', '60fps', 'smooth'],
					undefined
				]
			] as const
		).map(([id, action, label, description, keywords, agentReplacement]) =>
			defineEditorCommand({
				id,
				agent: agentReplacement ? false : undefined,
				agentReplacement,
				label,
				scope: 'timeline',
				description,
				keywords,
				exclusive: true,
				args: z.object({
					itemIds: z.array(z.string().min(1)).min(1).optional().describe('Target clip ids')
				}),
				enabled: (_ctx, args) => needsItem(args.itemIds?.[0]),
				run: (_ctx, args) => {
					const itemIds = args.itemIds ?? (editorSelection.itemId ? [editorSelection.itemId] : []);
					if (itemIds.length === 0)
						return commandFailure('missing', m.video_editor_command_reason_select_clip());
					return tasks.enhance(action, itemIds);
				}
			})
		),
		...(
			[
				[
					'music.cutOnBeats',
					'cut',
					m.video_editor_beats_cut,
					'Split music clip itemId on every 4th beat (detecting beats first if missing) without moving other clips.',
					['split', 'bars', 'rhythm', 'tempo', 'beats']
				],
				[
					'music.syncToBeats',
					'sync',
					m.video_editor_beats_sync,
					"Snap video clips on other tracks to the beat markers of music clip itemId (detecting beats first if missing), adjusting those video clips' timing and lengths.",
					['align to music', 'beat sync', 'montage', 'rhythm', 'tempo']
				]
			] as const
		).map(([id, action, label, description, keywords]) =>
			defineEditorCommand({
				id,
				label,
				scope: 'timeline',
				description,
				keywords,
				exclusive: true,
				args: itemArgs,
				enabled: (_ctx, args) => needsItem(args.itemId),
				run: (_ctx, args) => {
					const itemId = selectedItem(args.itemId);
					if (!itemId)
						return commandFailure('missing', m.video_editor_command_reason_select_clip());
					return tasks.beats(action, itemId);
				}
			})
		),
		defineEditorCommand({
			id: 'captions.import',
			agent: false,
			label: m.video_editor_import_captions,
			scope: 'global',
			args: noArgs,
			run: async () => {
				await shell.imports.importCaptionsFromPicker();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'clip.extractSubtitles',
			agent: false,
			label: m.video_editor_extract_embedded_subtitles,
			scope: 'timeline',
			args: itemArgs,
			enabled: (_ctx, args) => needsItem(args.itemId),
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.openEmbeddedSubtitles(itemId);
			}
		}),
		defineEditorCommand({
			id: 'text.createVoice',
			agent: false,
			label: m.video_editor_text_create_voice,
			scope: 'timeline',
			args: z.object({ itemId: z.string().min(1), text: z.string().min(1) }),
			run: (_ctx, args) => {
				shell.openTextVoice(args.itemId, args.text);
				return ok();
			}
		})
	];
}
