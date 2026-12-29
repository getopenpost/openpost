import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
import { goto } from '$app/navigation';
import { setMode } from 'mode-watcher';
import { showToast } from '#lib/toast.ts';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { resolveAppPath } from '#lib/app-path.ts';

import { m } from '#lib/paraglide/messages.js';
import { ui } from '#lib/stores/ui.svelte.ts';
import { openDocs } from '#lib/docs-links.ts';
import { FEEDBACK_SHORTCUT, QUICK_NOTE_SHORTCUT, VOICE_NOTE_SHORTCUT } from '#lib/shortcuts.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { publicationView } from '#lib/stores/publication-view.svelte.ts';
import {
	getSettingsDestinations,
	ownsAnyOrganization,
	settingsDestinationIcons
} from '#lib/settings-navigation.ts';
import { singleSettings } from '#lib/settings-search.ts';
import { quickNote, speakQuickNote } from '#lib/scratchpad/quick-note-state.svelte.ts';
import { canRecordVoice } from '#lib/voice-note/surfaces.ts';
import { workflowDraftCreation } from '#lib/workflows/api.ts';
import type { Workspace } from '#lib/api/client.ts';
import type { UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';
import { commandPalette } from './palette-store.svelte';
import type {
	CommandPaletteGroup,
	CommandPaletteItem,
	CommandProvider
} from './palette-store.svelte';

export interface AppCommandContext {
	/** The signed-in shell renders Feedback and the quick note; editor routes do not. */
	shellDialogs: () => boolean;
	isInstanceAdmin: () => boolean;
	showHostedBilling: boolean;
	unsavedChanges: UnsavedChangesContext | null;
}

function open(href: string) {
	return () => goto(resolveAppPath(href));
}

export function createAppCommandProvider(context: AppCommandContext): CommandProvider {
	async function switchWorkspace(workspace: Workspace) {
		const from = workspaceCtx.currentWorkspace?.id;
		if (workspace.id === from) return;
		const session = captureQueryMutationSession();
		if (
			context.unsavedChanges &&
			!(await context.unsavedChanges.confirmDiscard('workspace-switch'))
		)
			return;
		if (!queryMutationSessionIsCurrent(session) || workspaceCtx.currentWorkspace?.id !== from)
			return;
		const available = workspaceCtx.workspaces.find((candidate) => candidate.id === workspace.id);
		if (available) await workspaceCtx.setWorkspace(available);
	}

	const createWorkflowDraft = workflowDraftCreation();

	async function newWorkflow() {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		if (!workspaceID) return;
		try {
			const workflow = await createWorkflowDraft(workspaceID);
			await goto(resolveAppPath(`/workflows/${workflow.id}`));
		} catch (cause) {
			if (!isAbortError(cause))
				showToast(toUserMessage(cause, m.workflows_operation_failed()), 'error');
		}
	}

	function newPost() {
		if (!ui.startNewPost()) return;
		return goto(resolveAppPath('/'));
	}

	return () => {
		const workspace = workspaceCtx.currentWorkspace;
		const canEdit = Boolean(workspace?.can_edit);
		const settingsLabel = m.common_settings();
		const studioLabel = m.nav_studio();
		const linksLabel = m.compose_ai_context_links();
		const settingsDestinations = getSettingsDestinations({
			instanceAdmin: context.isInstanceAdmin(),
			hostedBilling: context.showHostedBilling,
			workspace,
			workspaceLoading: workspaceCtx.loading,
			ownsAnyOrganization: ownsAnyOrganization(workspaceCtx.workspaces)
		});

		const navigation: CommandPaletteItem[] = [
			{
				id: 'nav:today',
				label: m.common_today(),
				icon: 'home',
				run: open('/today')
			},
			{
				id: 'nav:posts',
				label: m.common_posts(),
				icon: 'publications',
				run: open(publicationView.href)
			},
			{
				id: 'nav:posts-calendar',
				label: m.command_palette_posts_calendar(),
				icon: 'calendar',
				context: m.common_posts(),
				run: () => {
					publicationView.remember('calendar');
					return goto(resolveAppPath('/calendar'));
				}
			},
			{
				id: 'nav:posts-list',
				searchOnly: true,
				label: m.command_palette_posts_list(),
				icon: 'publications',
				context: m.common_posts(),
				run: () => {
					publicationView.remember('list');
					return goto(resolveAppPath(publicationView.listHref));
				}
			},
			{
				id: 'nav:inbox',
				label: m.common_inbox(),
				icon: 'communications',
				run: open('/inbox/engagement')
			},
			{
				id: 'nav:notifications',
				searchOnly: true,
				label: m.common_notifications(),
				icon: 'notification',
				run: open('/inbox/notifications')
			},
			{
				id: 'nav:analytics',
				label: m.common_analytics(),
				icon: 'analytics',
				run: open('/analytics')
			},
			{
				id: 'nav:links',
				label: linksLabel,
				icon: 'link',
				run: open('/analytics/links')
			},
			{
				id: 'nav:link-clicks',
				searchOnly: true,
				label: m.common_clicks(),
				icon: 'analytics',
				context: linksLabel,
				run: open('/analytics/links/clicks')
			},
			...(canEdit
				? [
						{
							id: 'nav:ideas',
							label: m.common_ideas(),
							keywords: [
								m.scratchpad_title(),
								m.compose_ai_context_notes(),
								m.scratchpad_inspire()
							],
							icon: 'sparkles',
							run: open('/ideas')
						} satisfies CommandPaletteItem
					]
				: []),
			{
				id: 'nav:studio',
				label: studioLabel,
				icon: 'editors',
				run: open('/studio')
			},
			{
				id: 'nav:video-editor',
				searchOnly: true,
				label: m.editor_start_video_title(),
				icon: 'video',
				context: studioLabel,
				run: open('/video-editor')
			},
			{
				id: 'nav:image-editor',
				searchOnly: true,
				label: m.editor_start_image_title(),
				icon: 'image',
				context: studioLabel,
				run: open('/image-editor')
			},
			{
				id: 'nav:recorder',
				searchOnly: true,
				label: m.record_title(),
				icon: 'camera',
				context: studioLabel,
				run: open('/record')
			},
			{
				id: 'nav:templates',
				searchOnly: true,
				label: m.common_templates(),
				icon: 'media',
				context: studioLabel,
				run: open('/templates')
			},
			{
				id: 'nav:voice-profiles',
				searchOnly: true,
				label: m.ideate_voice_profiles(),
				icon: 'edit',
				context: studioLabel,
				run: open('/voice-profiles')
			},
			{
				id: 'nav:prompts',
				searchOnly: true,
				label: m.sidebar_prompts(),
				icon: 'sparkles',
				context: studioLabel,
				run: open('/prompts')
			},
			{
				id: 'nav:media',
				label: m.common_media(),
				icon: 'media',
				run: open('/media')
			},
			{
				id: 'nav:automations',
				label: m.nav_automations(),
				icon: 'repeat',
				run: open('/workflows')
			},
			{
				id: 'nav:accounts',
				label: m.common_accounts(),
				icon: 'organization',
				run: open('/accounts')
			},
			{
				id: 'nav:settings',
				label: settingsLabel,
				icon: 'settings',
				run: open('/settings')
			},
			...settingsDestinations.map((destination): CommandPaletteItem => ({
				id: `nav:settings:${destination.id}`,
				searchOnly: true,
				label: destination.label,
				icon: settingsDestinationIcons[destination.id],
				context: settingsLabel,
				keywords: [settingsLabel],
				run: open(`/settings?tab=${destination.id}`)
			})),
			...singleSettings(settingsDestinations).map((setting): CommandPaletteItem => ({
				id: `nav:setting:${setting.target}`,
				searchOnly: true,
				label: setting.label,
				icon: settingsDestinationIcons[setting.destination.id],
				context: setting.destination.label,
				keywords: setting.words ? [settingsLabel, setting.words] : [settingsLabel],
				run: open(setting.href)
			}))
		];

		const create: CommandPaletteItem[] = canEdit
			? [
					{
						id: 'create:post',
						label: m.common_new_post(),
						icon: 'compose',
						run: newPost
					},
					...(context.shellDialogs()
						? [
								{
									id: 'create:note',
									label: m.create_work_new(),
									icon: 'idea',
									keywords: [m.scratchpad_title(), m.common_ideas()],
									shortcut: QUICK_NOTE_SHORTCUT,
									run: () => void (quickNote.open = true)
								} satisfies CommandPaletteItem,
								...(canRecordVoice()
									? [
											{
												id: 'create:voice',
												label: m.voice_note_say(),
												icon: 'audio',
												keywords: [m.common_microphone(), m.create_work_new()],
												shortcut: VOICE_NOTE_SHORTCUT,
												run: speakQuickNote
											} satisfies CommandPaletteItem
										]
									: [])
							]
						: []),
					{
						id: 'create:plan-draft',
						label: m.command_palette_plan_draft(),
						icon: 'calendar',
						keywords: [m.compose_schedule()],
						keepsOpen: true,
						run: () => void (commandPalette.planningDraft = true)
					},
					{
						id: 'create:video',
						searchOnly: true,
						label: m.common_new_video(),
						icon: 'video',
						run: open('/video-editor/new')
					},
					{
						id: 'create:quick-trim',
						searchOnly: true,
						label: m.video_editor_quick_trim_title(),
						icon: 'editors',
						context: studioLabel,
						run: open('/video-editor/new?preset=quick-trim')
					},
					{
						id: 'create:image',
						searchOnly: true,
						label: m.command_palette_new_image(),
						icon: 'image',
						run: open('/image-editor/new')
					},
					{
						id: 'create:workflow',
						searchOnly: true,
						label: m.workflows_new(),
						icon: 'repeat',
						keywords: [m.nav_automations()],
						run: newWorkflow
					}
				]
			: [];

		const workspaces: CommandPaletteItem[] = [
			...workspaceCtx.workspaces
				.filter((candidate) => candidate.id !== workspace?.id)
				.map((candidate): CommandPaletteItem => ({
					id: `workspace:switch:${candidate.id}`,
					label: m.command_palette_switch_workspace({ name: candidate.name }),
					icon: 'swap',
					keywords: [candidate.name, m.sidebar_switch_workspace()],
					run: () => switchWorkspace(candidate)
				})),
			{
				id: 'workspace:settings',
				searchOnly: true,
				label: m.common_workspace_settings(),
				icon: 'settings',
				run: open('/settings?tab=general')
			}
		];

		const preferences: CommandPaletteItem[] = [
			{
				id: 'preferences:light',
				label: m.command_palette_theme_light(),
				icon: 'appearance',
				run: () => setMode('light')
			},
			{
				id: 'preferences:dark',
				label: m.command_palette_theme_dark(),
				icon: 'appearance',
				run: () => setMode('dark')
			},
			{
				id: 'preferences:system',
				searchOnly: true,
				label: m.command_palette_theme_system(),
				icon: 'appearance',
				run: () => setMode('system')
			},
			{
				id: 'preferences:help',
				label: m.common_help(),
				icon: 'help',
				keywords: [m.app_error_documentation(), 'docs guides support'],
				run: () => openDocs()
			},
			...(context.shellDialogs()
				? ([
						{
							id: 'preferences:feedback',
							label: feedbackLabel(),
							keywords: [m.feedback_open(), 'help support founder'],
							icon: 'feedback',
							shortcut: FEEDBACK_SHORTCUT,
							run: () => openFeedback()
						}
					] satisfies CommandPaletteItem[])
				: [])
		];

		const groups: CommandPaletteGroup[] = [
			{ id: 'create', heading: m.common_create(), items: create },
			{
				id: 'navigation',
				heading: m.command_palette_group_navigation(),
				items: navigation.map((item) => ({ ...item, enterLabel: m.video_editor_export_open() }))
			},
			{ id: 'workspace', heading: m.settings_workspace(), items: workspaces },
			{
				id: 'preferences',
				heading: m.common_preferences(),
				items: preferences
			}
		];
		return groups.filter((group) => group.items.length > 0);
	};
}
