import { m } from '#lib/paraglide/messages.js';
import { getLocale, type Locale } from '#lib/paraglide/runtime.js';
import type { ThemeIconRole } from '@openpost/ui/themes/index';
import type { ThemePreviewScene } from './theme-preview-types.js';

interface NavigationItem {
	label: string;
	role: ThemeIconRole;
}

interface PreviewCard {
	title: string;
	status: string;
	color: string;
}

interface UpNextItem {
	title: string;
	time: string;
}

interface PreviewMetric {
	label: string;
	value: string;
	delta?: number;
	deltaText?: string;
	trend: number[];
}

interface PreviewNotice {
	tone: 'success' | 'warning' | 'danger' | 'info';
	title: string;
	description: string;
}

export interface ThemePreviewCopy {
	scenes: Record<ThemePreviewScene, { eyebrow: string; title: string }>;
	sidebarNavigation: NavigationItem[];
	sidebarFooter: NavigationItem[];
	newPost: string;
	search: string;
	upNext: string;
	viewAll: string;
	upNextItems: UpNextItem[];
	userName: string;
	userEmail: string;
	analytics: {
		title: string;
		accounts: string;
		range: string;
		summary: string;
		details: string;
		thisPeriod: string;
		metrics: PreviewMetric[];
		networks: string[];
		days: string[];
		/** Daily visibility per network, in the order of `networks`. */
		visibility: number[][];
	};
	mobileNavigation: NavigationItem[];
	previewNavigation: string;
	previewMobileNavigation: string;
	workspaceName: string;
	createPost: string;
	draft: string;
	composerBody: string;
	composerDestinations: string;
	review: string;
	shellStatement: string;
	shellDescription: string;
	shellLayers: string[];
	cards: PreviewCard[];
	channels: string;
	tableHeaders: { publication: string; status: string; reach: string };
	tableRows: Array<{ publication: string; status: string; reach: string }>;
	settings: string[];
	workspaceDefault: string;
	enabled: string;
	workspaceNameLabel: string;
	defaultTimezone: string;
	cancel: string;
	saveChanges: string;
	deleteDraftLabel: string;
	deleteDraftTitle: string;
	deleteDraftDescription: string;
	keepDraft: string;
	delete: string;
	notices: PreviewNotice[];
	emptyTitle: string;
	emptyDescription: string;
	loadingWorkspace: string;
	loadingPublications: string;
}

function localizedCompactNumber(locale: Locale, value: number): string {
	return new Intl.NumberFormat(locale, {
		maximumFractionDigits: 1,
		notation: 'compact'
	}).format(value);
}

function localizedSlot(locale: Locale, day: number, hour: number): string {
	return new Intl.DateTimeFormat(locale, {
		weekday: 'short',
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(new Date(Date.UTC(2026, 8, day, hour)));
}

/** Two weeks of daily visibility for four networks, shaped like a real account. */
const PREVIEW_VISIBILITY = [
	[120, 40, 60, 20],
	[180, 90, 40, 30],
	[90, 60, 30, 10],
	[260, 120, 80, 40],
	[310, 160, 90, 30],
	[150, 70, 50, 20],
	[110, 50, 40, 20],
	[220, 140, 60, 50],
	[480, 210, 120, 60],
	[390, 180, 100, 40],
	[240, 120, 70, 30],
	[300, 170, 90, 50],
	[560, 260, 140, 70],
	[420, 200, 110, 60]
];

export function themePreviewCopy(locale: Locale = getLocale()): ThemePreviewCopy {
	const options = { locale } as const;
	const workspaceName = 'Northstar';
	return {
		scenes: {
			shell: {
				eyebrow: m.theme_preview_shell_eyebrow({}, options),
				title: workspaceName
			},
			dashboard: {
				eyebrow: m.theme_preview_dashboard_eyebrow({}, options),
				title: m.theme_preview_dashboard_title({}, options)
			},
			cards: {
				eyebrow: m.theme_preview_cards_eyebrow({}, options),
				title: m.theme_preview_cards_title({}, options)
			},
			composer: {
				eyebrow: m.common_new_post({}, options),
				title: m.theme_preview_composer_title({}, options)
			},
			calendar: {
				eyebrow: m.theme_preview_calendar_eyebrow({}, options),
				title: m.theme_preview_calendar_title({}, options)
			},
			tables: {
				eyebrow: m.theme_preview_tables_eyebrow({}, options),
				title: m.theme_preview_tables_title({}, options)
			},
			settings: {
				eyebrow: m.common_workspace_settings({}, options),
				title: workspaceName
			},
			forms: {
				eyebrow: m.theme_preview_forms_eyebrow({}, options),
				title: m.theme_preview_forms_title({}, options)
			},
			dialog: {
				eyebrow: m.theme_preview_dialog_eyebrow({}, options),
				title: m.theme_preview_dialog_title({}, options)
			},
			notices: {
				eyebrow: m.theme_preview_notices_eyebrow({}, options),
				title: m.theme_preview_notices_title({}, options)
			},
			empty: {
				eyebrow: m.theme_preview_empty_eyebrow({}, options),
				title: m.theme_preview_empty_title({}, options)
			},
			loading: {
				eyebrow: m.theme_preview_scene_loading({}, options),
				title: m.theme_preview_loading_title({}, options)
			},
			'image-editor': {
				eyebrow: m.theme_preview_scene_image_editor({}, options),
				title: m.theme_preview_protected_editor_title({}, options)
			},
			'video-editor': {
				eyebrow: m.theme_preview_scene_video_editor({}, options),
				title: m.theme_preview_protected_editor_title({}, options)
			}
		},
		sidebarNavigation: [
			{ label: m.common_posts({}, options), role: 'publications' },
			{ label: m.common_inbox({}, options), role: 'communications' },
			{ label: m.common_analytics({}, options), role: 'analytics' },
			{ label: m.common_create({}, options), role: 'sparkles' },
			{ label: m.nav_studio({}, options), role: 'editors' },
			{ label: m.common_media({}, options), role: 'media' },
			{ label: m.nav_automations({}, options), role: 'repeat' }
		],
		sidebarFooter: [
			{ label: m.common_accounts({}, options), role: 'organization' },
			{ label: m.common_settings({}, options), role: 'settings' }
		],
		newPost: m.common_new_post({}, options),
		search: m.command_palette_open({}, options),
		upNext: m.sidebar_up_next({}, options),
		viewAll: m.sidebar_view_all({}, options),
		upNextItems: [
			{
				title: m.theme_preview_item_launch_notes({}, options),
				time: localizedSlot(locale, 13, 17)
			},
			{
				title: m.theme_preview_item_behind_build({}, options),
				time: localizedSlot(locale, 14, 11)
			},
			{
				title: m.theme_preview_item_customer_lesson({}, options),
				time: localizedSlot(locale, 15, 14)
			}
		],
		userName: 'Rita Santos',
		userEmail: 'rita@northstar.co',
		analytics: {
			title: m.common_analytics({}, options),
			accounts: m.common_all_accounts({}, options),
			range: m.analytics_range_days({ days: 30 }, options),
			summary: m.analytics_leader_visibility(
				{
					network: 'Threads',
					value: localizedCompactNumber(locale, 4_900),
					runnerUp: 'LinkedIn',
					runnerUpValue: localizedCompactNumber(locale, 3_800)
				},
				options
			),
			details: `${m.analytics_range_days({ days: 30 }, options)} · ${m.analytics_account_total({ count: 6 }, options)}`,
			thisPeriod: m.analytics_this_period({}, options),
			metrics: [
				{
					label: m.analytics_visibility({}, options),
					value: localizedCompactNumber(locale, 12_500),
					trend: [12, 14, 11, 18, 16, 22, 19, 28, 24, 31, 26, 38, 30, 42]
				},
				{
					label: m.analytics_summary_engagement({}, options),
					value: localizedCompactNumber(locale, 1_240),
					trend: [8, 9, 12, 10, 14, 13, 17, 15, 19, 18, 22, 20, 25, 27]
				},
				{
					label: m.analytics_summary_followers({}, options),
					value: localizedCompactNumber(locale, 6_900),
					delta: 157,
					deltaText: '+157',
					trend: [60, 61, 61, 62, 63, 63, 64, 65, 65, 66, 67, 67, 68, 69]
				}
			],
			networks: ['Threads', 'LinkedIn', 'Bluesky', 'Mastodon'],
			days: PREVIEW_VISIBILITY.map((_, index) =>
				new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(
					new Date(Date.UTC(2026, 7, 30 + index))
				)
			),
			visibility: PREVIEW_VISIBILITY
		},
		mobileNavigation: [
			{ label: m.common_calendar({}, options), role: 'calendar' },
			{ label: m.common_posts({}, options), role: 'publications' },
			{ label: m.sidebar_new({}, options), role: 'add' },
			{ label: m.common_media({}, options), role: 'media' },
			{ label: m.sidebar_more({}, options), role: 'menu' }
		],
		previewNavigation: m.theme_preview_navigation_label({}, options),
		previewMobileNavigation: m.theme_preview_mobile_navigation_label({}, options),
		workspaceName,
		createPost: m.common_create_post({}, options),
		draft: m.activity_status_draft({}, options),
		composerBody: m.theme_preview_composer_body({}, options),
		composerDestinations: 'LinkedIn · Bluesky · Threads',
		review: m.video_editor_speech_review({}, options),
		shellStatement: m.theme_preview_shell_statement({}, options),
		shellDescription: m.theme_preview_shell_description({}, options),
		shellLayers: [
			m.theme_preview_layer_navigation({}, options),
			m.settings_instance_content({}, options),
			m.common_actions({}, options)
		],
		cards: [
			{
				title: m.theme_preview_item_launch_notes({}, options),
				status: m.theme_preview_status_ready({}, options),
				color: 'var(--chart-1)'
			},
			{
				title: m.theme_preview_item_behind_build({}, options),
				status: m.activity_status_draft({}, options),
				color: 'var(--chart-2)'
			},
			{
				title: m.theme_preview_item_customer_lesson({}, options),
				status: m.activity_status_scheduled({}, options),
				color: 'var(--chart-3)'
			}
		],
		channels: m.theme_preview_channels({ count: 2 }, options),
		tableHeaders: {
			publication: m.common_post({}, options),
			status: m.common_status({}, options),
			reach: m.common_reach({}, options)
		},
		tableRows: [
			{
				publication: m.theme_preview_item_launch_notes({}, options),
				status: m.activity_status_published({}, options),
				reach: localizedCompactNumber(locale, 12_400)
			},
			{
				publication: m.theme_preview_item_build_log({}, options),
				status: m.activity_status_scheduled({}, options),
				reach: '—'
			},
			{
				publication: m.theme_preview_item_customer_lesson({}, options),
				status: m.activity_status_draft({}, options),
				reach: '—'
			}
		],
		settings: [
			m.theme_preview_default_timezone({}, options),
			m.theme_preview_setting_safeguards({}, options),
			m.theme_preview_setting_approvals({}, options),
			m.common_notifications({}, options)
		],
		workspaceDefault: m.common_workspace_default({}, options),
		enabled: m.settings_value_enabled({}, options),
		workspaceNameLabel: m.common_workspace_name({}, options),
		defaultTimezone: m.theme_preview_default_timezone({}, options),
		cancel: m.common_cancel({}, options),
		saveChanges: m.common_save_changes({}, options),
		deleteDraftLabel: m.theme_preview_delete_draft_label({}, options),
		deleteDraftTitle: m.common_delete_this_draft({}, options),
		deleteDraftDescription: m.theme_preview_delete_draft_description({}, options),
		keepDraft: m.theme_preview_keep_draft({}, options),
		delete: m.common_delete({}, options),
		notices: [
			{
				tone: 'success',
				title: m.theme_preview_notice_published_title({}, options),
				description: m.theme_preview_notice_published_description({}, options)
			},
			{
				tone: 'warning',
				title: m.theme_preview_notice_review_title({}, options),
				description: m.theme_preview_notice_review_description({}, options)
			},
			{
				tone: 'danger',
				title: m.theme_preview_notice_failed_title({}, options),
				description: m.theme_preview_notice_failed_description({}, options)
			},
			{
				tone: 'info',
				title: m.common_draft_saved({}, options),
				description: m.theme_preview_notice_saved_description({}, options)
			}
		],
		emptyTitle: m.theme_preview_empty_state_title({}, options),
		emptyDescription: m.theme_preview_empty_state_description({}, options),
		loadingWorkspace: m.theme_preview_loading_workspace({}, options),
		loadingPublications: m.theme_preview_loading_publications({}, options)
	};
}
