/*
 * Editor commands that act on the open editor shell: project, dialogs,
 * workspaces, layout and long-running clip tasks.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { ui } from '#lib/stores/ui.svelte.ts';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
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
			id: 'project.save',
			agent: false,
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
			description: 'Rename the open project. Without a name the header title becomes editable.',
			args: z.object({ name: z.string().trim().min(1).max(200).optional() }),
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
		defineEditorCommand({
			id: 'workspace.exitPage',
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
			id: 'media.importWorkspace',
			label: m.video_editor_import_media,
			scope: 'global',
			description:
				'Add Workspace Media items (ids from list_media) to the project media. Reuses an item imported before. Returns mediaIds in the same order; place them with timeline.placeMedia or media.insert.',
			exclusive: true,
			args: z.object({
				workspaceMediaIds: z.array(z.string().min(1)).min(1).max(20)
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
				'Create an empty sequence and open it. Returns sequenceId; later batches edit the open sequence.',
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
			description: 'Duplicate the open sequence (or sequenceId) and open the copy.',
			exclusive: true,
			args: z.object({
				sequenceId: z.string().min(1).optional(),
				name: z.string().trim().min(1).max(200).optional()
			}),
			enabled: (_ctx, args) =>
				(args.sequenceId ?? sequenceStore.activeSequence?.id) !== undefined ||
				m.video_editor_command_reason_unavailable(),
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
				'Show a sequence in the timeline; null shows the main sequence. Later batches edit it.',
			exclusive: true,
			// null opens the main sequence.
			args: z.object({ sequenceId: z.string().min(1).nullable() }),
			run: (_ctx, args) =>
				shell.showSequence(args.sequenceId)
					? ok()
					: commandFailure('missing', m.video_editor_command_reason_unavailable())
		}),
		defineEditorCommand({
			id: 'sequence.rename',
			label: m.common_rename,
			scope: 'timeline',
			description: 'Rename a sequence by id.',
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
				'Open a nested sequence or composition by id as a timeline tab; later batches edit it. sequence.switch shows the main sequence.',
			exclusive: true,
			args: z.object({ compositionId: z.string().min(1) }),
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
			exclusive: true,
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
				exclusive: true,
				args: z.object({
					itemIds: z.array(z.string().min(1)).min(1).optional()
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
				['music.detectBeats', 'detect', m.video_editor_beats_detect],
				['music.cutOnBeats', 'cut', m.video_editor_beats_cut],
				['music.syncToBeats', 'sync', m.video_editor_beats_sync]
			] as const
		).map(([id, action, label]) =>
			defineEditorCommand({
				id,
				label,
				scope: 'timeline',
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
