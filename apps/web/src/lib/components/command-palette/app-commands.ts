import { goto } from '$app/navigation';
import { setMode } from 'mode-watcher';
import { showToast } from '#lib/toast.ts';
import { resolveAppPath } from '#lib/app-path.ts';
import { m } from '#lib/paraglide/messages.js';
import { ui } from '#lib/stores/ui.svelte.ts';
import { FEEDBACK_SHORTCUT } from '#lib/shortcuts.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { publicationView } from '#lib/stores/publication-view.svelte.ts';
import {
	getSettingsDestinations,
	ownsAnyOrganization,
	settingsDestinationIcons
} from '#lib/settings-navigation.ts';
import { saveWorkflow } from '#lib/workflows/api.ts';
import type { Workspace } from '#lib/api/client.ts';
import type { UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';
import type {
	CommandPaletteGroup,
	CommandPaletteItem,
	CommandProvider
} from './palette-store.svelte';

export interface AppCommandContext {
	/** The signed-in shell renders Preferences and Feedback; editor routes do not. */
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
		if (workspace.id === workspaceCtx.currentWorkspace?.id) return;
		if (context.unsavedChanges && !context.unsavedChanges.confirmDiscard('workspace-switch'))
			return;
		await workspaceCtx.setWorkspace(workspace);
	}

	async function newWorkflow() {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		if (!workspaceID) return;
		try {
			const workflow = await saveWorkflow(workspaceID, '', {
				name: m.workflows_untitled(),
				description: '',
				expected_revision: 0,
				definition: { schema: 1, source: { kind: 'manual' }, steps: [] }
			});
			await goto(resolveAppPath(`/workflows/${workflow.id}`));
		} catch (cause) {
			showToast(cause instanceof Error ? cause.message : m.workflows_operation_failed(), 'error');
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

		const navigation: CommandPaletteItem[] = [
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
				label: m.common_clicks(),
				icon: 'analytics',
				context: linksLabel,
				run: open('/analytics/links/clicks')
			},
			...(canEdit
				? [
						{
							id: 'nav:ideas',
							label: m.common_create(),
							keywords: [
								m.scratchpad_title(),
								m.common_ideas(),
								m.common_drafts(),
								m.scratchpad_inspire()
							],
							icon: 'sparkles',
							run: open('/ideate')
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
				label: m.editor_start_video_title(),
				icon: 'video',
				context: studioLabel,
				run: open('/video-editor')
			},
			{
				id: 'nav:image-editor',
				label: m.editor_start_image_title(),
				icon: 'image',
				context: studioLabel,
				run: open('/image-editor')
			},
			{
				id: 'nav:recorder',
				label: m.record_title(),
				icon: 'camera',
				context: studioLabel,
				run: open('/record')
			},
			{
				id: 'nav:templates',
				label: m.common_templates(),
				icon: 'media',
				context: studioLabel,
				run: open('/templates')
			},
			{
				id: 'nav:voice-profiles',
				label: m.ideate_voice_profiles(),
				icon: 'edit',
				context: studioLabel,
				run: open('/voice-profiles')
			},
			{
				id: 'nav:prompts',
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
			...getSettingsDestinations({
				instanceAdmin: context.isInstanceAdmin(),
				hostedBilling: context.showHostedBilling,
				workspace,
				workspaceLoading: workspaceCtx.loading,
				ownsAnyOrganization: ownsAnyOrganization(workspaceCtx.workspaces)
			}).map(
				(destination): CommandPaletteItem => ({
					id: `nav:settings:${destination.id}`,
					label: destination.label,
					icon: settingsDestinationIcons[destination.id],
					context: settingsLabel,
					keywords: [settingsLabel],
					run: open(`/settings?tab=${destination.id}`)
				})
			)
		];

		const create: CommandPaletteItem[] = canEdit
			? [
					{
						id: 'create:post',
						label: m.common_new_post(),
						icon: 'compose',
						run: newPost
					},
					{
						id: 'create:video',
						label: m.common_new_video(),
						icon: 'video',
						run: open('/video-editor/new')
					},
					{
						id: 'create:quick-trim',
						label: m.video_editor_quick_trim_title(),
						icon: 'editors',
						context: studioLabel,
						run: open('/video-editor/new?preset=quick-trim')
					},
					{
						id: 'create:image',
						label: m.command_palette_new_image(),
						icon: 'image',
						run: open('/image-editor/new')
					},
					{
						id: 'create:workflow',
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
				.map(
					(candidate): CommandPaletteItem => ({
						id: `workspace:switch:${candidate.id}`,
						label: m.command_palette_switch_workspace({ name: candidate.name }),
						icon: 'swap',
						keywords: [candidate.name, m.sidebar_switch_workspace()],
						run: () => switchWorkspace(candidate)
					})
				),
			{
				id: 'workspace:settings',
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
				label: m.command_palette_theme_system(),
				icon: 'appearance',
				run: () => setMode('system')
			},
			...(context.shellDialogs()
				? ([
						{
							id: 'preferences:open',
							label: m.common_preferences(),
							icon: 'controls',
							run: () => void (ui.isPreferencesOpen = true)
						},
						{
							id: 'preferences:feedback',
							label: m.feedback_open(),
							icon: 'feedback',
							shortcut: FEEDBACK_SHORTCUT,
							run: () => ui.openFeedback()
						}
					] satisfies CommandPaletteItem[])
				: [])
		];

		const groups: CommandPaletteGroup[] = [
			{
				id: 'navigation',
				heading: m.command_palette_group_navigation(),
				items: navigation
			},
			{ id: 'create', heading: m.common_create(), items: create },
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
