import { resolveBuiltInTheme } from '@openpost/ui/themes/builtins';
import type { Samples } from './api.ts';
import {
	accounts,
	at,
	iso,
	logo,
	martaID,
	minutesAgo,
	now,
	organizationID,
	postID,
	postSpecs,
	settingsName,
	timezone,
	workspaceID,
	type Schemas
} from './world.ts';

const settings = {
	allow_review_links: true,
	approver_review_only: false,
	avatar_url: logo,
	color: '#c2571a',
	media_cleanup_days: 14,
	name: settingsName,
	random_delay_minutes: 0,
	require_client_review: false,
	slot_end_hour: 21,
	slot_interval_minutes: 60,
	slot_start_hour: 8,
	settingsName,
	timezone,
	week_start: 1
} as const;

const brand = { display_name: 'OpenPost' };

const engagement = (
	id: string,
	person: string,
	platform: string,
	excerpt: string,
	post: string,
	minutes: number,
	read = false
): Schemas['UserNotification'] => ({
	id: `sample-notification-${id}`,
	user_id: martaID,
	workspace_id: workspaceID,
	type: 'new_engagement',
	title: `${person} replied`,
	body: excerpt,
	href: '/inbox/engagement',
	payload_json: '{}',
	created_at: minutesAgo(minutes),
	...(read && { read_at: minutesAgo(minutes - 5) }),
	subject: {
		kind: 'comment',
		person,
		platform,
		excerpt,
		post_id: postID(post),
		post_text: postSpecs.find((spec) => spec.id === post)?.title
	}
});

let notifications: Schemas['UserNotification'][] = [
	engagement(
		'ines',
		'Inês Couto',
		'instagram',
		'Do the cups fit under an espresso machine?',
		'kiln-open',
		14
	),
	{
		id: 'sample-notification-refused',
		user_id: martaID,
		workspace_id: workspaceID,
		type: 'publish_failed',
		title: 'Pinterest did not take a post',
		body: 'Reconnect the account, then retry.',
		href: `/publications/${postID('saturday-class')}`,
		payload_json: '{}',
		created_at: minutesAgo(190),
		subject: {
			post_id: postID('saturday-class'),
			post_text: 'Saturday class photos',
			post_status: 'failed',
			destinations: [
				{ platform: 'pinterest', status: 'failed', reason: 'The account needs to sign in again.' },
				{ platform: 'instagram', status: 'published' },
				{ platform: 'facebook', status: 'published' }
			]
		}
	},
	engagement(
		'tomas',
		'Tomás Avelar',
		'threads',
		'Three fingers. This is not up for debate.',
		'handle-question',
		260
	),
	{
		id: 'sample-notification-live',
		user_id: martaID,
		workspace_id: workspaceID,
		type: 'post_published',
		title: 'Your post is live',
		body: '',
		href: `/publications/${postID('evening-print')}`,
		payload_json: '{}',
		created_at: at(-2, '12:16'),
		read_at: at(-2, '12:40'),
		subject: {
			post_id: postID('evening-print'),
			post_text: 'Estuary, evening',
			post_status: 'published',
			destinations: [
				{ platform: 'instagram', status: 'published' },
				{ platform: 'pinterest', status: 'published' },
				{ platform: 'facebook', status: 'published' }
			]
		}
	},
	engagement(
		'greta',
		'Greta Holm',
		'mastodon',
		'The two new stars are my favourite part.',
		'linocut-carving',
		60 * 24 * 3,
		true
	)
];

const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);

let marta: Schemas['UserProfile'] = {
	avatar_url: '',
	composer_experience: 'unified',
	created_at: '2026-01-12T09:00:00Z',
	display_name: 'Marta Reis',
	email: 'marta@example.com',
	email_verified: true,
	has_password: true,
	id: martaID,
	is_admin: false,
	is_managed: false,
	legal_acceptance_required: false,
	password_usable: true,
	public_profile_enabled: false,
	public_profile_visible_fields: [],
	username: 'marta'
};

export const workspaceSamples: Samples = {
	'/app/bootstrap': {
		get: {
			authenticated: true,
			selected_workspace_id: workspaceID,
			selected_workspace_settings: settings,
			user: marta,
			workspaces: [
				{
					avatar_url: logo,
					can_approve: true,
					can_connect: true,
					can_edit: true,
					color: settings.color,
					created_at: '2026-01-12T09:00:00Z',
					id: workspaceID,
					name: settings.name,
					organization_id: organizationID,
					organization_name: settings.name,
					organization_role: 'owner',
					review_only_access: false,
					role: 'admin',
					sso_authenticated: false,
					sso_identity_linked: false,
					sso_required: false
				}
			]
		}
	},
	'/auth/config': {
		get: {
			email_verification_required: false,
			legal_acceptance_required: false,
			password_reset_enabled: true,
			public_profiles_enabled: true,
			purchase_choice_required: false,
			registration_enabled: true,
			waitlist_enabled: false,
			work_account_sign_in: false
		}
	},
	'/auth/profile': {
		patch: async ({ json }) => {
			const { $schema: _, ...input } = await json<Schemas['UpdateProfileInputBody']>();
			return (marta = { ...marta, ...input });
		}
	},
	'/telemetry/config': {
		get: { enabled: false, edition: 'sample', environment: 'sample', revision: '', version: '' }
	},
	'/themes/resolved': {
		get: ({ query }) =>
			resolveBuiltInTheme('dither-orange', query.get('scheme') === 'dark' ? 'dark' : 'light')
	},
	'/app-branding/{workspace_id}': {
		get: {
			can_manage: true,
			enabled: false,
			effective: brand,
			organization: brand,
			organization_id: organizationID,
			workspace_id: workspaceID,
			revision: 1
		}
	},
	'/billing/status': {
		get: {
			access_restricted: false,
			billing_contact_email: 'marta@example.com',
			billing_period: 'monthly',
			can_manage_billing: true,
			cancel_at_period_end: false,
			current_period_end: iso(nextMonth),
			period_start: iso(monthStart),
			organization_id: organizationID,
			workspace_id: workspaceID,
			plan_id: 'pro',
			provider: 'paddle',
			provider_costs: [],
			status: 'active',
			limits: { social_accounts: 15, seats: 3, workspaces: 3 },
			usage: { social_accounts: accounts.length, seats: 2, workspaces: 1 }
		}
	},
	'/feedback/conversation/unread': { get: () => ({ unread: false }) },
	'/notifications': {
		get: () => ({
			items: notifications,
			unread_count: notifications.filter((item) => !item.read_at).length
		})
	},
	'/notifications/read': {
		post: async ({ json }) => {
			const { ids } = await json<Schemas['ChangeNotificationsInputBody']>();
			const read_at = new Date().toISOString();
			notifications = notifications.map((item) =>
				!ids?.length || ids.includes(item.id) ? { ...item, read_at: item.read_at ?? read_at } : item
			);
			return null;
		}
	},
	'/workspaces/{id}/setup/composition': { post: { claimed: false } },
	'/workspaces/{id}/setup': {
		get: {
			activated: true,
			visible: false,
			completed_steps: 4,
			total_steps: 4,
			steps: (['workspace', 'destination', 'composition', 'publication'] as const).map((id) => ({
				id,
				completed: true
			}))
		}
	}
};
