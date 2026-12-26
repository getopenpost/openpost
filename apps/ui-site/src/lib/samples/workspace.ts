import type { Samples } from './api.ts';

export const sampleWorkspaceID = '5a3c1c52-0f7e-4c53-9f0e-6a1d2f3b4c5d';
const organizationID = '8d1f6f2e-3b6a-4b39-8f0c-1c2d3e4f5a6b';

export const workspaceSamples: Samples = {
	'/app/bootstrap': {
		get: {
			authenticated: true,
			selected_workspace_id: sampleWorkspaceID,
			selected_workspace_settings: {
				allow_review_links: true,
				approver_review_only: false,
				avatar_url: '',
				color: '#c2571a',
				media_cleanup_days: 14,
				name: 'Little Tram Studio',
				random_delay_minutes: 0,
				require_client_review: false,
				slot_end_hour: 21,
				slot_interval_minutes: 60,
				slot_start_hour: 8,
				timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
				week_start: 1
			},
			user: {
				avatar_url: '',
				composer_experience: 'unified',
				created_at: '2026-01-12T09:00:00Z',
				display_name: 'Marta Reis',
				email: 'marta@example.com',
				email_verified: true,
				has_password: true,
				id: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
				is_admin: false,
				is_managed: false,
				legal_acceptance_required: false,
				password_usable: true,
				public_profile_enabled: false,
				public_profile_visible_fields: [],
				username: 'marta'
			},
			workspaces: [
				{
					avatar_url: '',
					can_approve: true,
					can_connect: true,
					can_edit: true,
					color: '#c2571a',
					created_at: '2026-01-12T09:00:00Z',
					id: sampleWorkspaceID,
					name: 'Little Tram Studio',
					organization_id: organizationID,
					organization_name: 'Little Tram Studio',
					organization_role: 'owner',
					review_only_access: false,
					role: 'admin',
					sso_authenticated: false,
					sso_identity_linked: false,
					sso_required: false
				}
			]
		}
	}
};
