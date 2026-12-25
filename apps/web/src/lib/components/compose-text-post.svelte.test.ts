import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { client, type SocialAccount, type User, type Workspace } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { queryClient } from '#lib/query/client.ts';
import { auth, registerAuthQueryAuthorizationBoundary } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import ComposeTextPost from './compose-text-post.svelte';
import '../../routes/layout.css';

type Publication = components['schemas']['PublicationResponse'];

const getMock = vi.spyOn(client, 'GET');
const postMock = vi.spyOn(client, 'POST');
const putMock = vi.spyOn(client, 'PUT');

const workspace: Workspace = {
	id: 'ws-composer',
	name: 'Composer Workspace',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-09-01T10:00:00Z',
	organization_id: '',
	organization_name: '',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};

const user: User = {
	...userProfileDefaults,
	id: 'user-composer',
	email: 'founder@example.com',
	username: 'founder',
	public_profile_enabled: false,
	is_admin: false,
	is_managed: false,
	has_password: true,
	legal_acceptance_required: false,
	email_verified: true,
	created_at: '2026-09-01T10:00:00Z'
};

const blueskyAccount: SocialAccount = {
	id: 'acc-bsky',
	slug: 'founder',
	platform: 'bluesky',
	account_id: 'did:plc:founder',
	account_username: 'founder.bsky.social',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	thread_replies_supported: true,
	messaging_supported: false,
	messages_enabled: false,
	grant_destination_count: 1,
	shared_grant: false
};

function savedDraft(): Publication {
	return {
		id: 'pub-clean-1',
		workspace_id: workspace.id,
		created_by: user.id,
		title: '',
		intent: 'post',
		creation_preset: 'post',
		creation_source: 'web',
		content_profile: 'short_text',
		source_text: 'Ready to ship',
		status: 'draft',
		revision: 2,
		random_delay_minutes: 0,
		random_delay_inherited: true,
		metadata: {},
		created_at: '2026-09-01T10:00:00Z',
		updated_at: '2026-09-01T10:05:00Z',
		repost_override: { mode: 'inherit' },
		media: [],
		segments: [
			{
				id: 'seg-1',
				position: 0,
				body: 'Ready to ship',
				title: '',
				description: '',
				settings: {},
				media: []
			}
		],
		renditions: [
			{
				id: 'ren-1',
				publication_id: 'pub-clean-1',
				social_account_id: blueskyAccount.id,
				platform: 'bluesky',
				target_key: 'default',
				profile: 'short_text',
				output_profile: 'bluesky.post',
				format_locked: false,
				status: 'draft',
				error_retryable: false,
				body: 'Ready to ship',
				title: '',
				description: '',
				settings: {},
				media: [],
				segments: [
					{
						id: 'rseg-1',
						publication_segment_id: 'seg-1',
						position: 0,
						status: 'draft',
						error_retryable: false,
						body: 'Ready to ship',
						title: '',
						description: '',
						media_inherited: true,
						settings: {},
						media: []
					}
				]
			}
		]
	};
}

function healthyReadiness() {
	return {
		advertisable: true,
		connectable: true,
		analytics_ready: true,
		discoverable: true,
		executable: true,
		observable: true,
		publishable: true,
		state: 'healthy',
		facts: {
			approval: 'approved',
			authorization: 'authorized',
			configuration: 'configured',
			control: 'enabled',
			live_certification: 'passed',
			local_test: 'passed',
			policy: 'allowed'
		}
	};
}

function callsFor(spy: { mock: { calls: readonly unknown[][] } }, path: string) {
	return spy.mock.calls.filter((call) => call[0] === path);
}

describe('ComposeTextPost publishing requests', () => {
	let restoreBoundary: () => void = () => {};

	beforeEach(() => {
		restoreBoundary = registerAuthQueryAuthorizationBoundary(auth);
		queryClient.clear();
		auth.setUser(user);
		workspaceCtx.currentWorkspace = workspace;
		workspaceCtx.workspaces = [workspace];
		workspaceCtx.settingsWorkspaceID = workspace.id;
		workspaceCtx.settings = {
			...workspaceCtx.settings,
			timezone: 'UTC',
			random_delay_minutes: 0
		};
		getMock.mockReset();
		postMock.mockReset();
		putMock.mockReset();

		getMock.mockImplementation(async (path) => {
			if (path === '/accounts') return { data: [blueskyAccount], response: new Response() };
			if (path === '/social-sets') return { data: [], response: new Response() };
			if (path === '/capabilities') {
				return {
					data: {
						capabilities: [
							{
								provider: 'bluesky',
								profile: 'short_text',
								output_profile: 'bluesky.post',
								text_limit: 300,
								settings: []
							}
						]
					},
					response: new Response()
				};
			}
			if (path === '/posting-schedules/next-slot') {
				return { data: { next_slot: null }, response: new Response() };
			}
			if (path === '/publications/{id}/reviews') {
				return { data: [], response: new Response() };
			}
			if (path === '/ai/post-builder/status') {
				return { data: { available: false }, response: new Response() };
			}
			if (path === '/publications/{id}') {
				return { data: savedDraft(), response: new Response() };
			}
			return { data: [], response: new Response() };
		});
	});

	afterEach(() => {
		Object.defineProperty(document, 'visibilityState', {
			value: 'visible',
			configurable: true
		});
		restoreBoundary();
	});

	it('publishes a clean saved draft without sending a redundant PUT', async () => {
		await page.viewport(1280, 900);
		postMock.mockImplementation(async (path) => {
			if (path === '/capabilities/resolve') {
				return {
					data: {
						accounts: [
							{
								account_id: blueskyAccount.id,
								provider: 'bluesky',
								profile: 'short_text',
								output_profile: 'bluesky.post',
								compatible: true,
								text_limit: 300,
								issues: [],
								settings: [],
								immediate_readiness: healthyReadiness(),
								scheduled_readiness: healthyReadiness()
							}
						]
					},
					response: new Response()
				};
			}
			if (path === '/publications/{id}/validate') {
				return { data: { issues: [] }, response: new Response() };
			}
			if (path === '/publications/{id}/publish-now') {
				return {
					data: { publication_id: 'pub-clean-1', revision: 3, renditions: [] },
					response: new Response()
				};
			}
			return { data: {}, response: new Response() };
		});

		const screen = await render(
			ComposeTextPost,
			{ initialPublication: savedDraft() },
			{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
		);

		await vi.waitFor(() => expect(callsFor(postMock, '/capabilities/resolve')).toHaveLength(1));

		await screen.getByTestId('composer-delivery-menu').click();
		await page.getByRole('menuitem', { name: /Publish now/i }).click();

		await vi.waitFor(() =>
			expect(callsFor(postMock, '/publications/{id}/publish-now')).toHaveLength(1)
		);
		expect(callsFor(putMock, '/publications/{id}')).toHaveLength(0);
		expect(callsFor(postMock, '/capabilities/resolve')).toHaveLength(1);
		expect(callsFor(postMock, '/publications/{id}/validate')).toHaveLength(1);
	});

	it('runs resolve and validate only once when a publish attempt fails', async () => {
		await page.viewport(1280, 900);
		postMock.mockImplementation(async (path) => {
			if (path === '/capabilities/resolve') {
				return {
					data: {
						accounts: [
							{
								account_id: blueskyAccount.id,
								provider: 'bluesky',
								profile: 'short_text',
								output_profile: 'bluesky.post',
								compatible: true,
								text_limit: 300,
								issues: [],
								settings: [],
								immediate_readiness: healthyReadiness(),
								scheduled_readiness: healthyReadiness()
							}
						]
					},
					response: new Response()
				};
			}
			if (path === '/publications/{id}/validate') {
				return {
					data: {
						issues: [
							{
								severity: 'error',
								code: 'text_too_long',
								provider: 'bluesky',
								message: 'Post exceeds Bluesky limit.',
								fallback_message: 'Post exceeds Bluesky limit.'
							}
						]
					},
					response: new Response()
				};
			}
			return { data: {}, response: new Response() };
		});

		const screen = await render(
			ComposeTextPost,
			{ initialPublication: savedDraft() },
			{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
		);

		await vi.waitFor(() => expect(callsFor(postMock, '/capabilities/resolve')).toHaveLength(1));

		await screen.getByTestId('composer-delivery-menu').click();
		await page.getByRole('menuitem', { name: /Publish now/i }).click();

		await vi.waitFor(() =>
			expect(callsFor(postMock, '/publications/{id}/validate')).toHaveLength(1)
		);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(callsFor(putMock, '/publications/{id}')).toHaveLength(0);
		expect(callsFor(postMock, '/capabilities/resolve')).toHaveLength(1);
		expect(callsFor(postMock, '/publications/{id}/validate')).toHaveLength(1);
		expect(callsFor(postMock, '/publications/{id}/publish-now')).toHaveLength(0);
	});

	it('does not autosave when the tab is hidden while a publish is in flight', async () => {
		await page.viewport(1280, 900);
		let holdResolve = false;
		let heldResolveStarted = false;
		let releaseResolve!: () => void;
		const resolveHeld = new Promise<void>((resolve) => {
			releaseResolve = resolve;
		});
		const healthyResolve = () => ({
			data: {
				accounts: [
					{
						account_id: blueskyAccount.id,
						provider: 'bluesky',
						profile: 'short_text',
						output_profile: 'bluesky.post',
						compatible: true,
						text_limit: 300,
						issues: [],
						settings: [],
						immediate_readiness: healthyReadiness(),
						scheduled_readiness: healthyReadiness()
					}
				]
			},
			response: new Response()
		});
		postMock.mockImplementation(async (path) => {
			if (path === '/capabilities/resolve') {
				if (holdResolve) {
					heldResolveStarted = true;
					await resolveHeld;
				}
				return healthyResolve();
			}
			if (path === '/publications/{id}/validate') {
				return { data: { issues: [] }, response: new Response() };
			}
			if (path === '/publications/{id}/publish-now') {
				return {
					data: { publication_id: 'pub-clean-1', revision: 4, renditions: [] },
					response: new Response()
				};
			}
			return { data: {}, response: new Response() };
		});
		putMock.mockResolvedValue({
			data: { ...savedDraft(), revision: 3, source_text: 'Ready to ship https://example.com' },
			response: new Response()
		});

		const screen = await render(
			ComposeTextPost,
			{ initialPublication: savedDraft() },
			{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
		);

		await vi.waitFor(() => expect(callsFor(postMock, '/capabilities/resolve')).toHaveLength(1));

		// Add a URL atomically so the draft is dirty and publish must await capability resolution.
		holdResolve = true;
		const editor = page.getByRole('textbox').first();
		await userEvent.fill(editor, 'Ready to ship https://example.com');

		await screen.getByTestId('composer-delivery-menu').click();
		await page.getByRole('menuitem', { name: /Publish now/i }).click();

		await vi.waitFor(() => expect(heldResolveStarted).toBe(true));
		expect(callsFor(putMock, '/publications/{id}')).toHaveLength(0);

		// Hiding the tab while publish is in flight must not trigger an autosave PUT.
		Object.defineProperty(document, 'visibilityState', {
			value: 'hidden',
			configurable: true
		});
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((resolve) => setTimeout(resolve, 50));

		expect(callsFor(putMock, '/publications/{id}')).toHaveLength(0);

		// Releasing the in-flight publish completes cleanly with one save.
		releaseResolve();
		await vi.waitFor(() =>
			expect(callsFor(postMock, '/publications/{id}/publish-now')).toHaveLength(1)
		);
		expect(callsFor(putMock, '/publications/{id}')).toHaveLength(1);
	});
});
