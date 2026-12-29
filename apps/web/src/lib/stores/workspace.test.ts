import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client, type Workspace } from '#lib/api/client.ts';
import {
	billingQueryKeys,
	developerQueryKeys,
	openPostBootstrapQueryKeys,
	openPostQueryKeys
} from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import { WorkspaceContext } from './workspace.svelte';

const mocks = { delete: vi.fn(), get: vi.fn(), patch: vi.fn() };

const workspaceA = {
	id: 'workspace-a',
	name: 'Workspace A',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-01-01T00:00:00Z',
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
} satisfies Workspace;

const workspaceB = {
	...workspaceA,
	id: 'workspace-b',
	name: 'Workspace B'
} satisfies Workspace;

const bootstrapUser = {
	id: 'user-1',
	email: 'person@example.com',
	username: 'person',
	display_name: 'Person',
	avatar_url: '',
	public_profile_enabled: false,
	public_profile_visible_fields: [],
	is_admin: false,
	is_managed: false,
	has_password: true,
	password_usable: true,
	legal_acceptance_required: false,
	email_verified: true,
	composer_experience: 'unified' as const,
	created_at: '2026-01-01T00:00:00Z'
};

function settings(timezone: string) {
	return {
		avatar_url: '',
		color: '#f97316',
		timezone,
		week_start: 1,
		media_cleanup_days: 14 as const,
		random_delay_minutes: 5,
		slot_start_hour: 6,
		slot_end_hour: 22,
		slot_interval_minutes: 30
	};
}

function bootstrap(
	workspaces: Workspace[],
	selectedWorkspaceID: string | null,
	selectedWorkspaceSettings: ReturnType<typeof settings> | null
) {
	return {
		authenticated: true,
		user: bootstrapUser,
		workspaces,
		selected_workspace_id: selectedWorkspaceID,
		selected_workspace_settings: selectedWorkspaceSettings
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((resolvePromise) => {
		resolve = resolvePromise;
	});
	return { promise, resolve };
}

const storageData = new Map<string, string>();

describe('workspace settings state', () => {
	beforeEach(() => {
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storageData.get(key) ?? null,
			setItem: (key: string, value: string) => void storageData.set(key, String(value)),
			removeItem: (key: string) => void storageData.delete(key),
			clear: () => storageData.clear(),
			key: (index: number) => [...storageData.keys()][index] ?? null,
			get length() {
				return storageData.size;
			}
		});
		vi.stubGlobal('indexedDB', {
			deleteDatabase: vi.fn()
		});
		vi.stubGlobal('window', {});
		vi.clearAllMocks();
		mocks.get.mockReset();
		mocks.patch.mockReset();
		mocks.delete.mockReset();
		vi.spyOn(client, 'GET').mockImplementation(mocks.get);
		vi.spyOn(client, 'PATCH').mockImplementation(mocks.patch);
		vi.spyOn(client, 'DELETE').mockImplementation(mocks.delete);
		queryClient.clear();
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		storageData.clear();
		localStorage.removeItem('openpost_current_workspace');
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it('deduplicates concurrent workspace initialization requests', async () => {
		const workspaceLoad = deferred<{
			data: ReturnType<typeof bootstrap>;
			error: null;
			response: Response;
		}>();
		mocks.get.mockImplementation((path: string) => {
			if (path === '/app/bootstrap') return workspaceLoad.promise;
			throw new Error(`Unexpected GET ${path}`);
		});
		const context = new WorkspaceContext(true);

		const firstInitialization = context.initialize();
		const secondInitialization = context.initialize();

		expect(mocks.get.mock.calls.filter(([path]) => path === '/app/bootstrap')).toHaveLength(1);

		workspaceLoad.resolve({
			data: bootstrap([workspaceA], workspaceA.id, settings('Europe/Lisbon')),
			error: null,
			response: new Response(null, { status: 200 })
		});
		await Promise.all([firstInitialization, secondInitialization]);

		expect(mocks.get.mock.calls.filter(([path]) => path === '/app/bootstrap')).toHaveLength(1);
		expect(
			mocks.get.mock.calls.filter(([path]) => path === '/workspaces/{id}/settings')
		).toHaveLength(0);
		expect(context.currentWorkspace?.id).toBe(workspaceA.id);
		expect(context.settings).not.toHaveProperty('media_cleanup_days');
		expect(context.settingsReady).toBe(true);
		expect(context.loading).toBe(false);
	});

	it('keeps a manual workspace selection made while bootstrap is refreshing', async () => {
		const workspaceLoad = deferred<{
			data: ReturnType<typeof bootstrap>;
			error: null;
			response: Response;
		}>();
		mocks.get.mockImplementation((path: string) => {
			if (path === '/app/bootstrap') return workspaceLoad.promise;
			throw new Error(`Unexpected GET ${path}`);
		});
		queryClient.setQueryData(
			openPostBootstrapQueryKeys.workspaceSettings(workspaceB.id),
			settings('Europe/Lisbon')
		);
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA, workspaceB];
		context.currentWorkspace = workspaceA;

		const pendingRefresh = context.loadWorkspaces(workspaceA.id);
		await context.setWorkspace(workspaceB);
		workspaceLoad.resolve({
			data: bootstrap([workspaceA, workspaceB], workspaceA.id, settings('Europe/Berlin')),
			error: null,
			response: new Response(null, { status: 200 })
		});
		await pendingRefresh;

		expect(context.currentWorkspace?.id).toBe(workspaceB.id);
		expect(context.settingsWorkspaceID).toBe(workspaceB.id);
		expect(context.settings.timezone).toBe('Europe/Lisbon');
		expect(JSON.parse(localStorage.getItem('openpost_current_workspace') ?? '{}')).toMatchObject({
			id: workspaceB.id
		});
	});

	it('keeps a newer selection when a stale implicit refresh resolves late', async () => {
		const staleLoad = deferred<{
			data: ReturnType<typeof bootstrap>;
			error: null;
			response: Response;
		}>();
		const allowSelection = deferred<boolean>();
		const switchGuard = vi.fn(() => allowSelection.promise);
		mocks.get.mockImplementation(
			(
				path: string,
				options?: {
					params?: {
						query?: { preferred_workspace_id?: string };
						path?: { id?: string };
					};
				}
			) => {
				if (path === '/app/bootstrap') {
					if (options?.params?.query?.preferred_workspace_id === workspaceB.id) {
						return Promise.resolve({
							data: bootstrap([workspaceA, workspaceB], workspaceB.id, settings('Europe/Lisbon')),
							error: null,
							response: new Response(null, { status: 200 })
						});
					}
					return staleLoad.promise;
				}
				if (path === '/workspaces/{id}/settings') {
					return Promise.resolve({
						data: settings('Europe/Lisbon'),
						error: null,
						response: new Response(null, { status: 200 })
					});
				}
				throw new Error(`Unexpected GET ${path}`);
			}
		);
		queryClient.setQueryData(
			openPostBootstrapQueryKeys.workspaceSettings(workspaceB.id),
			settings('Europe/Lisbon')
		);
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA, workspaceB];
		context.currentWorkspace = workspaceA;
		localStorage.setItem('openpost_current_workspace', JSON.stringify(workspaceA));
		context.registerWorkspaceSwitchGuard(switchGuard);

		// The explicit creation-flow selection of B yields inside its switch guard
		// (guards run between the sequence bump and the persisted selection), so a
		// stale implicit onboarding refresh with intent A can start mid-flight.
		const pendingSelection = context.loadWorkspaces(workspaceB.id, {
			selectionIsCurrent: () => true
		});
		await vi.waitFor(() => expect(switchGuard).toHaveBeenCalled());
		const pendingRefresh = context.initialize();
		allowSelection.resolve(true);
		await pendingSelection;
		expect(context.currentWorkspace?.id).toBe(workspaceB.id);
		staleLoad.resolve({
			data: bootstrap([workspaceA, workspaceB], workspaceA.id, settings('Europe/Berlin')),
			error: null,
			response: new Response(null, { status: 200 })
		});
		await pendingRefresh;

		expect(context.workspaces).toEqual([workspaceA, workspaceB]);
		expect(context.currentWorkspace?.id).toBe(workspaceB.id);
		expect(JSON.parse(localStorage.getItem('openpost_current_workspace') ?? '{}')).toMatchObject({
			id: workspaceB.id
		});
	});

	it('does not restore a workspace after the requesting route becomes stale', async () => {
		const workspaceLoad = deferred<{
			data: ReturnType<typeof bootstrap>;
			error: null;
			response: Response;
		}>();
		mocks.get.mockImplementation((path: string) => {
			if (path === '/app/bootstrap') return workspaceLoad.promise;
			throw new Error(`Unexpected GET ${path}`);
		});
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA, workspaceB];
		context.currentWorkspace = workspaceA;
		let routeCurrent = true;

		const pendingInitialization = context.initialize(workspaceB.id, {
			selectionIsCurrent: () => routeCurrent
		});
		routeCurrent = false;
		workspaceLoad.resolve({
			data: bootstrap([workspaceA, workspaceB], workspaceB.id, settings('Europe/Berlin')),
			error: null,
			response: new Response(null, { status: 200 })
		});
		await pendingInitialization;

		expect(context.currentWorkspace?.id).toBe(workspaceA.id);
		expect(context.workspaces).toEqual([workspaceA, workspaceB]);
	});

	it('evicts workspace data when refreshed SSO policy removes access', async () => {
		const lockedWorkspace = {
			...workspaceA,
			sso_required: true,
			sso_authenticated: false
		};
		mocks.get.mockResolvedValueOnce({
			data: bootstrap([lockedWorkspace], lockedWorkspace.id, null),
			error: null,
			response: new Response(null, { status: 200 })
		});
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA];
		context.currentWorkspace = workspaceA;
		queryClient.setQueryData(openPostQueryKeys.accounts(workspaceA.id), [{ id: 'account-a' }]);

		await context.loadWorkspaces(workspaceA.id);

		expect(context.currentWorkspace).toMatchObject({
			id: workspaceA.id,
			sso_required: true,
			sso_authenticated: false
		});
		expect(context.settingsReady).toBe(false);
		expect(queryClient.getQueryData(openPostQueryKeys.accounts(workspaceA.id))).toBeUndefined();
	});

	it('evicts a lost workspace and reselects an accessible fallback', async () => {
		mocks.get
			.mockResolvedValueOnce({
				data: settings('Europe/Lisbon'),
				error: null,
				response: new Response(null, { status: 200 })
			})
			.mockResolvedValueOnce({
				data: null,
				error: { detail: 'Workspace B is unavailable.' },
				response: new Response(null, { status: 403 })
			})
			.mockResolvedValueOnce({
				data: settings('Europe/Lisbon'),
				error: null,
				response: new Response(null, { status: 200 })
			});
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA, workspaceB];
		queryClient.setQueryData(openPostQueryKeys.accounts(workspaceB.id), [{ id: 'account-b' }]);
		queryClient.setQueryData(billingQueryKeys.status(workspaceB.id), {
			workspace_id: workspaceB.id
		});

		await context.setWorkspace(workspaceA);
		expect(context.settingsReady).toBe(true);
		expect(context.settings.timezone).toBe('Europe/Lisbon');

		await context.setWorkspace(workspaceB);

		expect(context.workspaces).toEqual([workspaceA]);
		expect(context.currentWorkspace?.id).toBe(workspaceA.id);
		expect(context.settings.timezone).toBe('Europe/Lisbon');
		expect(context.settingsWorkspaceID).toBe(workspaceA.id);
		expect(context.settingsError).toBe('');
		expect(context.settingsLoading).toBe(false);
		expect(context.settingsReady).toBe(true);
		expect(queryClient.getQueryData(openPostQueryKeys.accounts(workspaceB.id))).toBeUndefined();
		expect(queryClient.getQueryData(billingQueryKeys.status(workspaceB.id))).toBeUndefined();
		expect(mocks.patch).not.toHaveBeenCalled();
	});

	it('does not overwrite workspace edits when stale settings finish refreshing', async () => {
		const refresh = deferred<{
			data: ReturnType<typeof settings>;
			error: null;
			response: Response;
		}>();
		mocks.get
			.mockResolvedValueOnce({
				data: settings('Europe/Lisbon'),
				error: null,
				response: new Response(null, { status: 200 })
			})
			.mockReturnValueOnce(refresh.promise);
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		context.settings.timezone = 'Europe/Paris';
		await queryClient.invalidateQueries({
			queryKey: openPostBootstrapQueryKeys.workspaceSettings(workspaceA.id)
		});

		const revalidation = context.loadSettings();
		refresh.resolve({
			data: settings('Europe/Berlin'),
			error: null,
			response: new Response(null, { status: 200 })
		});
		await revalidation;

		expect(context.settings.timezone).toBe('Europe/Paris');
		expect(context.settingsDirty).toBe(true);
		expect(
			queryClient.getQueryData(openPostBootstrapQueryKeys.workspaceSettings(workspaceA.id))
		).toMatchObject({ timezone: 'Europe/Berlin' });
	});

	it('clears current and persisted settings when the account has no workspaces', async () => {
		mocks.get
			.mockResolvedValueOnce({
				data: settings('Europe/Lisbon'),
				error: null,
				response: new Response(null, { status: 200 })
			})
			.mockResolvedValueOnce({
				data: bootstrap([], null, null),
				error: null,
				response: new Response(null, { status: 200 })
			});
		const context = new WorkspaceContext(true);

		await context.setWorkspace(workspaceA);
		expect(context.settingsReady).toBe(true);
		expect(localStorage.getItem('openpost_current_workspace')).not.toBeNull();

		const loadedBootstrap = await context.loadWorkspaces();

		expect(loadedBootstrap?.user?.id).toBe(bootstrapUser.id);
		expect(context.workspaces).toEqual([]);
		expect(context.currentWorkspace).toBeNull();
		expect(context.settings.timezone).toBe('UTC');
		expect(context.settingsWorkspaceID).toBe('');
		expect(context.settingsError).toBe('');
		expect(context.settingsLoading).toBe(false);
		expect(context.settingsReady).toBe(false);
		expect(localStorage.getItem('openpost_current_workspace')).toBeNull();
	});

	it('does not project saved settings after account state resets', async () => {
		const save = deferred<{
			data: null;
			error: null;
			response: Response;
		}>();
		mocks.patch.mockReturnValueOnce(save.promise);
		const context = new WorkspaceContext(true);
		context.currentWorkspace = workspaceA;
		context.workspaces = [workspaceA];
		context.settingsWorkspaceID = workspaceA.id;
		context.settings = {
			...context.settings,
			name: workspaceA.name,
			timezone: 'Europe/Lisbon'
		};
		context.savedSettings = { ...context.settings };
		localStorage.setItem('openpost_current_workspace', JSON.stringify(workspaceA));

		const pendingSave = context.saveSettings({ name: 'First actor edit' });
		context.reset();
		expect(context.workspaces).toEqual([]);
		expect(context.currentWorkspace).toBeNull();
		expect(context.settings.timezone).toBe('UTC');
		expect(context.settingsReady).toBe(false);
		expect(context.loading).toBe(false);
		expect(localStorage.getItem('openpost_current_workspace')).toBeNull();
		queryClient.clear();
		const nextActorWorkspace = { ...workspaceA, name: 'Next actor workspace' };
		context.currentWorkspace = nextActorWorkspace;
		context.workspaces = [nextActorWorkspace];
		context.settingsWorkspaceID = nextActorWorkspace.id;
		context.settings = {
			...context.settings,
			name: nextActorWorkspace.name,
			timezone: 'Europe/Berlin'
		};
		context.savedSettings = { ...context.settings };
		queryClient.setQueryData(openPostBootstrapQueryKeys.workspaceSettings(nextActorWorkspace.id), {
			...settings('Europe/Berlin'),
			name: nextActorWorkspace.name
		});
		save.resolve({
			data: null,
			error: null,
			response: new Response(null, { status: 204 })
		});

		await expect(pendingSave).resolves.toBeUndefined();
		expect(context.currentWorkspace).toEqual(nextActorWorkspace);
		expect(context.workspaces).toEqual([nextActorWorkspace]);
		expect(context.settings).toMatchObject({
			name: nextActorWorkspace.name,
			timezone: 'Europe/Berlin'
		});
		expect(
			queryClient.getQueryData(openPostBootstrapQueryKeys.workspaceSettings(nextActorWorkspace.id))
		).toMatchObject({
			name: nextActorWorkspace.name,
			timezone: 'Europe/Berlin'
		});
	});

	it('invalidates developer data after workspace and organization deletion', async () => {
		const workspace = { ...workspaceA, organization_id: 'organization-a' };
		for (const remove of ['workspace', 'organization'] as const) {
			mocks.delete.mockResolvedValueOnce({
				data: null,
				error: null,
				response: new Response(null, { status: 204 })
			});
			const context = new WorkspaceContext(true);
			context.workspaces = [workspace];
			queryClient.setQueryData(developerQueryKeys.apiTokens(), [{ id: 'token-1' }]);
			queryClient.setQueryData(developerQueryKeys.mcpActivity(8), [{ id: 'call-1' }]);
			queryClient.setQueryData(billingQueryKeys.status(workspaceB.id), {
				workspace_id: workspaceB.id
			});

			if (remove === 'workspace') {
				await context.deleteWorkspace(workspace.id, {
					confirmName: workspace.name,
					currentPassword: 'password'
				});
			} else {
				await context.deleteOrganization('organization-a', {
					confirmName: 'Organization A',
					currentPassword: 'password'
				});
			}

			expect(queryClient.getQueryState(developerQueryKeys.apiTokens())?.isInvalidated).toBe(true);
			expect(queryClient.getQueryState(developerQueryKeys.mcpActivity(8))?.isInvalidated).toBe(
				true
			);
			if (remove === 'workspace') {
				expect(
					queryClient.getQueryState(billingQueryKeys.status(workspaceB.id))?.isInvalidated
				).toBe(true);
			}
		}
	});

	it('ignores settings that arrive after a newer workspace switch', async () => {
		const firstLoad = deferred<{
			data: ReturnType<typeof settings>;
			error: null;
		}>();
		mocks.get
			.mockReturnValueOnce(firstLoad.promise)
			.mockResolvedValueOnce({ data: settings('Europe/Paris'), error: null });
		const context = new WorkspaceContext(true);

		const selectingA = context.setWorkspace(workspaceA);
		await context.setWorkspace(workspaceB);
		firstLoad.resolve({ data: settings('Europe/Lisbon'), error: null });
		await selectingA;

		expect(context.currentWorkspace?.id).toBe(workspaceB.id);
		expect(context.settingsWorkspaceID).toBe(workspaceB.id);
		expect(context.settings.timezone).toBe('Europe/Paris');
		expect(context.settingsReady).toBe(true);
	});

	it('keeps the current workspace when a switch guard declines', async () => {
		mocks.get.mockResolvedValueOnce({
			data: settings('Europe/Lisbon'),
			error: null
		});
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		const guard = vi.fn(() => false);
		context.registerWorkspaceSwitchGuard(guard);

		await expect(context.setWorkspace(workspaceB)).resolves.toBe(false);

		expect(guard).toHaveBeenCalledWith({ from: workspaceA, to: workspaceB });
		expect(context.currentWorkspace?.id).toBe(workspaceA.id);
		expect(context.settings.timezone).toBe('Europe/Lisbon');
		expect(localStorage.getItem('openpost_current_workspace')).toContain(workspaceA.id);
		expect(mocks.get).toHaveBeenCalledTimes(1);
	});

	it('fails a workspace switch closed when a guard throws', async () => {
		mocks.get.mockResolvedValueOnce({
			data: settings('Europe/Lisbon'),
			error: null
		});
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		context.registerWorkspaceSwitchGuard(() => {
			throw new Error('guard unavailable');
		});

		await expect(context.setWorkspace(workspaceB)).resolves.toBe(false);

		expect(context.currentWorkspace?.id).toBe(workspaceA.id);
		expect(mocks.get).toHaveBeenCalledTimes(1);
	});

	it('does not project a save after switching away and back to the same workspace', async () => {
		const save = deferred<{
			data: null;
			error: null;
			response: Response;
		}>();
		mocks.get.mockImplementation(
			(_path: string, options?: { params?: { path?: { id?: string } } }) =>
				Promise.resolve({
					data:
						options?.params?.path?.id === workspaceB.id
							? settings('Europe/Paris')
							: settings('Europe/Lisbon'),
					error: null
				})
		);
		mocks.patch.mockReturnValueOnce(save.promise);
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);

		const pendingSave = context.saveSettings({ name: 'Late server save' });
		await context.setWorkspace(workspaceB);
		await context.setWorkspace(workspaceA);
		context.settings.name = 'Current local draft';

		save.resolve({
			data: null,
			error: null,
			response: new Response(null, { status: 204 })
		});
		await pendingSave;

		expect(context.settings.name).toBe('Current local draft');
		expect(context.savedSettings.name).toBe(workspaceA.name);
		expect(context.currentWorkspace?.name).toBe(workspaceA.name);
		expect(localStorage.getItem('openpost_current_workspace')).toContain(workspaceA.name);
		expect(
			queryClient.getQueryData(openPostBootstrapQueryKeys.workspaceSettings(workspaceA.id))
		).not.toMatchObject({ name: 'Late server save' });
	});

	it('keeps edits made during a save and discards to the confirmed values', async () => {
		mocks.get.mockResolvedValueOnce({ data: settings('Europe/Lisbon'), error: null });
		const save = deferred<{ error: null }>();
		mocks.patch.mockReturnValueOnce(save.promise);
		const context = new WorkspaceContext(true);
		context.workspaces = [workspaceA];
		await context.setWorkspace(workspaceA);
		context.settings.name = '  Studio  ';
		context.settings.slot_start_hour = 8;
		const pending = context.saveSettings({
			name: 'Studio',
			slot_start_hour: 8,
			timezone: 'Europe/Paris',
			allow_review_links: true
		});
		context.settings.name = 'Studio Lisbon';
		context.settings.slot_start_hour = 6;
		save.resolve({ error: null });
		await pending;

		expect(context.settings).toMatchObject({
			name: 'Studio Lisbon',
			slot_start_hour: 6,
			timezone: 'Europe/Paris',
			allow_review_links: true
		});
		expect(context.settingsDirty).toBe(true);
		expect(context.currentWorkspace?.name).toBe('Studio');
		expect(context.workspaces[0].name).toBe('Studio');
		expect(
			queryClient.getQueryData(openPostBootstrapQueryKeys.workspaceSettings(workspaceA.id))
		).toMatchObject({ name: 'Studio', slot_start_hour: 8 });
		context.discardSettings();
		expect(context.settings).toMatchObject({ name: 'Studio', slot_start_hour: 8 });
		expect(context.settingsDirty).toBe(false);
	});

	it('reconciles overlapping saves per field even when a workspace switch is declined', async () => {
		mocks.get.mockResolvedValueOnce({ data: settings('Europe/Lisbon'), error: null });
		const first = deferred<{ error: null }>();
		mocks.patch.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ error: null });
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		context.registerWorkspaceSwitchGuard(() => false);
		const pending = context.saveSettings({ name: 'First', week_start: 0 });
		await context.saveSettings({ name: 'Second' });
		expect(await context.setWorkspace(workspaceB)).toBe(false);
		first.resolve({ error: null });
		await pending;
		expect(context.settings).toMatchObject({ name: 'Second', week_start: 0 });
		expect(context.settingsDirty).toBe(false);
	});

	it('does not let a refresh started before a confirmed save overwrite it', async () => {
		const refresh = deferred<{ data: ReturnType<typeof settings>; error: null }>();
		mocks.get
			.mockResolvedValueOnce({ data: settings('Europe/Lisbon'), error: null })
			.mockReturnValueOnce(refresh.promise);
		mocks.patch.mockResolvedValueOnce({ error: null });
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		const queryKey = openPostBootstrapQueryKeys.workspaceSettings(workspaceA.id);
		await queryClient.invalidateQueries({ queryKey });
		const loading = context.loadSettings();
		await context.saveSettings({ timezone: 'Europe/Paris' });
		refresh.resolve({ data: settings('Europe/Lisbon'), error: null });
		await loading;
		expect(context.settings.timezone).toBe('Europe/Paris');
		expect(context.settingsReady).toBe(true);
		expect(queryClient.getQueryData(queryKey)).toMatchObject({ timezone: 'Europe/Paris' });
	});

	it('ignores a pending save if the same workspace becomes SSO locked', async () => {
		mocks.get.mockResolvedValueOnce({ data: settings('Europe/Lisbon'), error: null });
		const save = deferred<{ error: null }>();
		mocks.patch.mockReturnValueOnce(save.promise);
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);
		const pending = context.saveSettings({ name: 'Private name' });
		await context.setWorkspace({ ...workspaceA, sso_required: true, sso_authenticated: false });
		save.resolve({ error: null });
		await pending;
		expect(context.currentWorkspace?.name).toBe(workspaceA.name);
		expect(context.settings.name).toBe('');
		expect(context.settingsReady).toBe(false);
	});

	it('tracks settingsDirty accurately across edits, reverts, discard, and save', async () => {
		mocks.get.mockResolvedValueOnce({
			data: settings('Europe/Lisbon'),
			error: null
		});
		mocks.patch.mockResolvedValueOnce({
			data: null,
			error: null,
			response: new Response(null, { status: 204 })
		});
		const context = new WorkspaceContext(true);
		await context.setWorkspace(workspaceA);

		expect(context.settingsDirty).toBe(false);

		context.settings.timezone = 'Europe/Paris';
		expect(context.settingsDirty).toBe(true);

		context.settings.timezone = 'Europe/Lisbon';
		expect(context.settingsDirty).toBe(false);

		context.settings.require_client_review = true;
		context.settings.slot_interval_minutes = 15;
		expect(context.settingsDirty).toBe(true);

		context.discardSettings();
		expect(context.settingsDirty).toBe(false);
		expect(context.settings.require_client_review).toBe(false);
		expect(context.settings.slot_interval_minutes).toBe(30);

		context.settings.name = 'Renamed Workspace';
		expect(context.settingsDirty).toBe(true);
		await context.saveSettings({ name: 'Renamed Workspace' });
		expect(context.settingsDirty).toBe(false);
	});

	it('tolerates SecurityError from blocked localStorage across workspace lifecycle operations', async () => {
		const securityError = () => {
			throw new DOMException('The operation is insecure.', 'SecurityError');
		};
		vi.stubGlobal('localStorage', {
			getItem: securityError,
			setItem: securityError,
			removeItem: securityError,
			clear: securityError,
			key: securityError,
			length: 0
		});
		mocks.get.mockImplementation((path: string) => {
			if (path === '/app/bootstrap') {
				return Promise.resolve({
					data: bootstrap([workspaceA, workspaceB], workspaceA.id, settings('Europe/Lisbon')),
					error: null,
					response: new Response(null, { status: 200 })
				});
			}
			if (path === '/workspaces/{id}/settings') {
				return Promise.resolve({
					data: settings('Europe/Paris'),
					error: null,
					response: new Response(null, { status: 200 })
				});
			}
			throw new Error(`Unexpected GET ${path}`);
		});
		mocks.patch.mockResolvedValueOnce({
			data: null,
			error: null,
			response: new Response(null, { status: 204 })
		});

		const context = new WorkspaceContext(true);
		expect(() => context.preferredWorkspaceID()).not.toThrow();
		expect(context.preferredWorkspaceID()).toBeUndefined();

		await expect(context.initialize()).resolves.toBeUndefined();
		expect(context.currentWorkspace?.id).toBe(workspaceA.id);

		await expect(context.setWorkspace(workspaceB)).resolves.toBe(true);
		expect(context.currentWorkspace?.id).toBe(workspaceB.id);

		await expect(context.saveSettings({ name: 'Private Mode Workspace' })).resolves.toBeUndefined();
		expect(context.currentWorkspace?.name).toBe('Private Mode Workspace');

		expect(() => context.reset()).not.toThrow();
		expect(context.currentWorkspace).toBeNull();

		// Also tolerate environments where reading globalThis.localStorage itself throws SecurityError.
		const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			get: securityError
		});
		try {
			expect(context.preferredWorkspaceID()).toBeUndefined();
			await expect(context.setWorkspace(workspaceA)).resolves.toBe(true);
			expect(() => context.reset()).not.toThrow();
		} finally {
			if (originalDescriptor) {
				Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
			}
		}
	});
});
