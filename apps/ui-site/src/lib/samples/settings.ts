import type { Samples } from './api.ts';
import { ready } from './composer.ts';
import {
	accounts,
	at,
	martaID,
	minutesAgo,
	organizationID,
	pictures,
	settingsName,
	timezone,
	workspaceID,
	type Schemas
} from './world.ts';

const createdAt = '2026-01-12T09:00:00Z';
const theme = { id: 'dither-orange', kind: 'built_in', version: 1 } as const;

const networks: [platform: string, name: string, sign: string][] = [
	['instagram', 'Instagram', 'oauth'],
	['threads', 'Threads', 'oauth'],
	['pinterest', 'Pinterest', 'oauth'],
	['facebook', 'Facebook Pages', 'oauth'],
	['bluesky', 'Bluesky', 'app_password'],
	['mastodon', 'Mastodon', 'oauth_oob'],
	['linkedin', 'LinkedIn', 'oauth'],
	['x', 'X', 'oauth'],
	['youtube', 'YouTube', 'oauth'],
	['tiktok', 'TikTok', 'oauth']
];

const topic = (
	id: string,
	group: string,
	email: Schemas['ChannelPreference']['email_frequency']
): Schemas['TopicDefinition'] => ({
	id,
	group,
	presentation_key: id,
	critical_in_app: false,
	default_preference: { in_app: true, email_frequency: email },
	email_frequencies: ['off', 'immediate', 'daily'],
	email_mutable: true,
	in_app_mutable: true,
	mute_applies: true,
	transactional: false
});
const topics = [
	topic('post_published', 'publishing', 'off'),
	topic('publish_failed', 'publishing', 'immediate'),
	topic('account_needs_attention', 'publishing', 'immediate'),
	topic('new_engagement', 'conversations', 'daily'),
	topic('new_message', 'conversations', 'daily')
];

export const settingsSamples: Samples = {
	'/accounts/providers': {
		get: networks.map(([platform, display_name, auth_mode]) => ({
			platform,
			display_name,
			auth_mode,
			configured: true,
			status: 'available',
			readiness: ready
		}))
	},
	'/provider-readiness': {
		get: {
			providers: accounts.map(({ id, platform }) => ({
				provider: platform,
				advertisable: true,
				blocking_issues: [],
				configured_app_state: 'ready',
				connectable: true,
				connected_accounts: 1,
				facts: ready.facts,
				state: 'healthy',
				accounts: [{ social_account_id: id, analytics: ready }]
			}))
		}
	},
	'/workspaces/{id}/deletion-preview': {
		get: {
			workspace_id: workspaceID,
			workspace_name: settingsName,
			blockers: [],
			recovery_possible: false,
			removed: ['access', 'content', 'connected_assets'],
			retained: ['required_records']
		}
	},
	'/workspaces/{id}/team': {
		get: {
			can_manage: true,
			current_seats: 2,
			invitations: [],
			members: [
				{
					user_id: martaID,
					display_name: 'Marta Reis',
					email: 'marta@example.com',
					avatar_url: '',
					role: 'admin',
					status: 'active',
					created_at: createdAt,
					updated_at: createdAt
				},
				{
					user_id: 'sample-user-duarte',
					display_name: 'Duarte Vale',
					email: 'duarte@example.com',
					avatar_url: '',
					role: 'editor',
					status: 'active',
					created_at: createdAt,
					updated_at: createdAt
				}
			]
		}
	},
	'/image-editor/presets': {
		get: { enabled: true, background_model_base_url: '', presets: [], schema_version: 2 }
	},
	'/image-editor/designs': { get: { can_edit: true, designs: [], total: 0 } },
	'/image-editor/brand-kit': {
		get: {
			workspace_id: workspaceID,
			exists: true,
			can_edit: true,
			name: settingsName,
			revision: 2,
			backgrounds: [],
			colors: [
				{ id: 'moss', name: 'Moss glaze', value: '#2f5d43' },
				{ id: 'tram', name: 'Tram orange', value: '#c2571a' },
				{ id: 'clay', name: 'Raw clay', value: '#cbb394' }
			],
			effect_presets: [],
			fonts: [],
			logos: [{ id: 'mark', name: 'Studio cup', media_id: pictures.shelf.id }],
			text_styles: []
		}
	},
	'/theme-settings': {
		get: {
			workspace_id: workspaceID,
			organization_id: organizationID,
			assignments_locked: false,
			can_manage_organization: true,
			can_manage_workspace: true,
			effective_selection: theme,
			organization_default: theme
		}
	},
	'/organizations': {
		get: [{ id: organizationID, name: settingsName, role: 'owner', created_at: createdAt }]
	},
	'/notifications/preferences': {
		get: {
			digest_configured: true,
			digest_time: '08:30',
			digest_timezone: timezone,
			email_address: 'marta@example.com',
			email_available: true,
			mutes: [],
			topic_definitions: topics,
			preferences: Object.fromEntries(topics.map((item) => [item.id, item.default_preference]))
		}
	},
	'/notifications/queue-reminders/{workspace_id}': {
		get: {
			workspace_id: workspaceID,
			workspace_name: settingsName,
			workspace_timezone: timezone,
			activated: true,
			email_available: true,
			low_runway_enabled: true,
			queue_emptied_enabled: true,
			runway_days: 3
		}
	},
	'/auth/sessions': {
		get: [
			{
				id: 'sample-session',
				current: true,
				device_name: 'Firefox on Linux',
				user_agent: 'Firefox',
				ip_address: '',
				created_at: at(-12, '09:00'),
				last_used_at: minutesAgo(1),
				expires_at: at(18, '09:00')
			}
		]
	},
	'/api-tokens': { get: [] },
	'/external-applications/installations': { get: [] }
};
