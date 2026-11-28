/*
 * Editor commands that act on the open editor shell: project, dialogs,
 * workspaces, layout and long-running clip tasks.
 */
import { z } from 'zod';
import { m } from '$lib/paraglide/messages';
import { ui } from '$lib/stores/ui.svelte';
import { isAbortError, toUserMessage } from '../errors';
import { editorSelection } from '../editor-selection.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { renameSequence } from '../sequences/sequence-actions';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { EditorShell } from '../shell/editor-shell.svelte';
import { LAYOUT_PRESETS } from '../shell/panel-sizing';
import { editorWorkspace } from '../workspaces/editor-workspace.svelte';
import { shortcutCommandLabels as labels } from './shortcut-labels';
import { commandFailure, defineEditorCommand } from './types';

const noArgs = z.object({});
const itemArgs = z.object({ itemId: z.string().min(1).optional() });

function selectedItem(itemId: string | undefined): string | null {
	return itemId ?? editorSelection.itemId;
}

function needsItem(itemId: string | undefined): true | string {
	return selectedItem(itemId) !== null || m.video_editor_command_reason_select_clip();
}

function ok() {
	return { ok: true as const };
}

export function createShellCommands(shell: EditorShell) {
	const { layout, dialogs, tasks, motion } = shell;
	const workspace = (
		id: 'edit' | 'color' | 'motion',
		shortcut: 'WORKSPACE_EDIT' | 'WORKSPACE_COLOR' | 'WORKSPACE_MOTION'
	) =>
		defineEditorCommand({
			id: `workspace.${id}`,
			label: labels[shortcut],
			scope: 'global',
			shortcuts: [shortcut],
			allowControls: true,
			args: noArgs,
			run: () => {
				motion.changeWorkspace(id);
				return ok();
			}
		});

	return [
		defineEditorCommand({
			id: 'project.save',
			label: labels.SAVE,
			scope: 'global',
			shortcuts: ['SAVE'],
			allowControls: true,
			args: noArgs,
			run: () => {
				shell.save();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.rename',
			label: m.common_rename,
			scope: 'global',
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				shell.renaming = true;
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.settings',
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
			label: labels.EXPORT,
			scope: 'global',
			shortcuts: ['EXPORT'],
			allowControls: true,
			args: noArgs,
			enabled: () => shell.env.project !== null || m.video_editor_command_reason_unavailable(),
			run: () => {
				dialogs.openExport();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'project.sendToOpenPost',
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
			label: m.video_editor_history,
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
			label: labels.SHOW_SHORTCUTS,
			scope: 'global',
			shortcuts: ['SHOW_SHORTCUTS'],
			allowControls: true,
			args: noArgs,
			run: () => {
				dialogs.openShortcuts();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'editor.feedback',
			label: m.feedback_open,
			scope: 'global',
			args: noArgs,
			run: () => {
				ui.openFeedback();
				return ok();
			}
		}),
		workspace('edit', 'WORKSPACE_EDIT'),
		workspace('color', 'WORKSPACE_COLOR'),
		workspace('motion', 'WORKSPACE_MOTION'),
		defineEditorCommand({
			id: 'workspace.exitPage',
			label: m.video_editor_back_to_edit,
			scope: 'global',
			keys: ['escape'],
			target: 'text',
			args: noArgs,
			// Escape leaves the Color and Motion pages when nothing closer handles it.
			enabled: () =>
				(editorWorkspace.current !== 'edit' && !dialogs.modalOpen) ||
				m.video_editor_command_reason_unavailable(),
			run: () => {
				motion.changeWorkspace('edit');
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'view.exitTheater',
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
			label: m.video_editor_import_media,
			scope: 'global',
			args: noArgs,
			run: async () => {
				try {
					await shell.imports.importFromPicker();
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
			id: 'media.record',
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
			args: noArgs,
			run: () => {
				shell.createSequence();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'sequence.duplicate',
			label: m.video_editor_sequence_duplicate,
			scope: 'timeline',
			args: noArgs,
			enabled: () =>
				sequenceStore.activeSequence !== undefined || m.video_editor_command_reason_unavailable(),
			run: () => {
				shell.duplicateActiveSequence();
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'sequence.switch',
			label: m.video_editor_sequence_open,
			scope: 'timeline',
			// null opens the main sequence.
			args: z.object({ sequenceId: z.string().min(1).nullable() }),
			run: (_ctx, args) =>
				shell.switchSequence(args.sequenceId)
					? ok()
					: commandFailure('missing', m.video_editor_command_reason_unavailable())
		}),
		defineEditorCommand({
			id: 'sequence.rename',
			label: m.common_rename,
			scope: 'timeline',
			args: z.object({ sequenceId: z.string().min(1), name: z.string().min(1) }),
			run: (_ctx, args) =>
				renameSequence(args.sequenceId, args.name)
					? { ok: true as const, changed: true }
					: commandFailure('unchanged', m.video_editor_command_reason_unavailable(), {
							silent: true
						})
		}),
		defineEditorCommand({
			id: 'sequence.close',
			label: m.video_editor_sequence_close,
			scope: 'timeline',
			args: z.object({ sequenceId: z.string().min(1) }),
			run: (_ctx, args) => {
				if (sequenceStore.activeSequenceId === args.sequenceId) shell.switchSequence(null);
				sequenceStore.closeTab(args.sequenceId);
				return { ok: true as const, changed: true };
			}
		}),
		defineEditorCommand({
			id: 'sequence.open',
			label: m.video_editor_sequence_open,
			scope: 'timeline',
			args: z.object({ compositionId: z.string().min(1) }),
			run: (_ctx, args) => {
				motion.openSequence(args.compositionId);
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'speech.cleanup',
			label: m.recording_cleanup_action,
			scope: 'global',
			args: z.object({
				mode: z.enum(['recording', 'fillers', 'silence']).default('recording'),
				itemIds: z.array(z.string().min(1)).optional()
			}),
			enabled: () =>
				dialogs.speechCleanupItemIds.length > 0 || m.video_editor_command_reason_select_clip(),
			run: (_ctx, args) => {
				dialogs.openSpeechCleanup(args.mode, args.itemIds ?? null);
				return ok();
			}
		}),
		defineEditorCommand({
			id: 'clip.freezeFrame',
			label: labels.FREEZE_FRAME,
			scope: 'timeline',
			shortcuts: ['FREEZE_FRAME'],
			args: itemArgs,
			enabled: (_ctx, args) => {
				if (tasks.freezingItemId) return m.video_editor_command_reason_busy();
				return needsItem(args.itemId);
			},
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.freezeFrame(itemId);
			}
		}),
		defineEditorCommand({
			id: 'clip.splitScenes',
			label: m.video_editor_scene_split,
			scope: 'timeline',
			args: itemArgs,
			enabled: (_ctx, args) => needsItem(args.itemId),
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.splitScenes(itemId);
			}
		}),
		defineEditorCommand({
			id: 'clip.transcribe',
			label: m.video_editor_captions_generate,
			scope: 'timeline',
			args: itemArgs,
			enabled: (_ctx, args) => needsItem(args.itemId),
			run: (_ctx, args) => {
				const itemId = selectedItem(args.itemId);
				if (!itemId) return commandFailure('missing', m.video_editor_command_reason_select_clip());
				return tasks.transcribeWithDefaults(itemId);
			}
		}),
		...(
			[
				['clip.cleanVoice', 'clean-voice', m.video_editor_enhance_clean_voice],
				['clip.removeNoise', 'remove-noise', m.video_editor_enhance_remove_noise],
				['clip.upscale', 'upscale', m.video_editor_enhance_upscale],
				['clip.smoothMotion', 'smooth-motion', m.video_editor_enhance_smooth_motion]
			] as const
		).map(([id, action, label]) =>
			defineEditorCommand({
				id,
				label,
				scope: 'timeline',
				args: z.object({ itemIds: z.array(z.string().min(1)).min(1).optional() }),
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
				['music.detectBeats', 'detect', m.video_editor_beats_detect],
				['music.cutOnBeats', 'cut', m.video_editor_beats_cut],
				['music.syncToBeats', 'sync', m.video_editor_beats_sync]
			] as const
		).map(([id, action, label]) =>
			defineEditorCommand({
				id,
				label,
				scope: 'timeline',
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
