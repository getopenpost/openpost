import { goto } from '$app/navigation';
import { setMode } from 'mode-watcher';
import { showToast } from '$lib/toast';
import { resolveAppPath } from '$lib/app-path';
import { m } from '$lib/paraglide/messages';
import { ui } from '$lib/stores/ui.svelte';
import { workspaceCtx } from '$lib/stores/workspace.svelte';
import { publicationView } from '$lib/stores/publication-view.svelte';
import { getSettingsDestinations, type SettingsDestinationID } from '$lib/settings-navigation';
import { saveWorkflow } from '$lib/workflows/api';
import type { ThemeIconRole } from '$lib/themes';
import type { Workspace } from '$lib/api/client';
import type { UnsavedChangesContext } from '$lib/unsaved-changes.svelte';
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

// Mirrors settings-navigation.svelte so a tab looks the same in both places.
const settingsIcons: Record<SettingsDestinationID, ThemeIconRole> = {
	profile: 'user',
	notifications: 'notification',
	security: 'security',
	developer: 'code',
	general: 'settings',
	brand: 'image',
	schedule: 'time',
	members: 'users',
	plan: 'billing',
	appearance: 'appearance',
	sso: 'key',
	audit: 'history',
	ownership: 'organization',
	instance: 'storage',
	configuration: 'controls',
	'ai-prompts': 'sparkles',
	users: 'users',
	'instance-audit': 'history',
	'app-branding': 'settings',
	accounts: 'settings',
	reposts: 'settings'
};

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
		const settingsLabel = m.sidebar_settings();
		const studioLabel = m.nav_studio();

		const navigation: CommandPaletteItem[] = [
			{
				id: 'nav:posts',
				label: m.sidebar_activity(),
				icon: 'publications',
				run: open(publicationView.href)
			},
			{
				id: 'nav:posts-calendar',
				label: m.command_palette_posts_calendar(),
				icon: 'calendar',
				context: m.sidebar_activity(),
				run: () => {
					publicationView.remember('calendar');
					return goto(resolveAppPath('/calendar'));
				}
			},
			{
				id: 'nav:posts-list',
				label: m.command_palette_posts_list(),
				icon: 'publications',
				context: m.sidebar_activity(),
				run: () => {
					publicationView.remember('list');
					return goto(resolveAppPath(publicationView.listHref));
				}
			},
			{
				id: 'nav:inbox',
				label: m.sidebar_communications(),
				icon: 'communications',
				run: open('/inbox/engagement')
			},
			{
				id: 'nav:notifications',
				label: m.notifications_heading(),
				icon: 'notification',
				run: open('/inbox/notifications')
			},
			{
				id: 'nav:analytics',
				label: m.sidebar_analytics(),
				icon: 'analytics',
				run: open('/analytics')
			},
			...(canEdit
				? [
						{
							id: 'nav:ideas',
							label: m.nav_ideas(),
							icon: 'sparkles',
							run: open('/ideate')
						} satisfies CommandPaletteItem
					]
				: []),
			{ id: 'nav:studio', label: studioLabel, icon: 'editors', run: open('/studio') },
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
				label: m.templates_title(),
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
			{ id: 'nav:media', label: m.sidebar_media(), icon: 'media', run: open('/media') },
			{
				id: 'nav:automations',
				label: m.nav_automations(),
				icon: 'repeat',
				run: open('/workflows')
			},
			{
				id: 'nav:accounts',
				label: m.sidebar_accounts(),
				icon: 'organization',
				run: open('/accounts')
			},
			{ id: 'nav:settings', label: settingsLabel, icon: 'settings', run: open('/settings') },
			...getSettingsDestinations(context.isInstanceAdmin(), {}, context.showHostedBilling).map(
				(destination): CommandPaletteItem => ({
					id: `nav:settings:${destination.id}`,
					label: destination.label,
					icon: settingsIcons[destination.id],
					context: settingsLabel,
					keywords: [settingsLabel],
					run: open(`/settings?tab=${destination.id}`)
				})
			)
		];

		const create: CommandPaletteItem[] = canEdit
			? [
					{ id: 'create:post', label: m.sidebar_new_post(), icon: 'compose', run: newPost },
					{
						id: 'create:video',
						label: m.command_palette_new_video(),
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
				label: m.sidebar_workspace_settings(),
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
							label: m.personal_preferences(),
							icon: 'controls',
							run: () => void (ui.isPreferencesOpen = true)
						},
						{
							id: 'preferences:feedback',
							label: m.feedback_open(),
							icon: 'feedback',
							run: () => ui.openFeedback()
						}
					] satisfies CommandPaletteItem[])
				: [])
		];

		const groups: CommandPaletteGroup[] = [
			{ id: 'navigation', heading: m.command_palette_group_navigation(), items: navigation },
			{ id: 'create', heading: m.command_palette_group_create(), items: create },
			{ id: 'workspace', heading: m.settings_workspace(), items: workspaces },
			{ id: 'preferences', heading: m.personal_preferences(), items: preferences }
		];
		return groups.filter((group) => group.items.length > 0);
	};
}
