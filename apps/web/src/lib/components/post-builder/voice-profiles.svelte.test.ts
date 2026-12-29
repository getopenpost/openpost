import { QueryClientProvider } from '@tanstack/svelte-query';
import {
	openPostQueryKeys,
	voiceProfileQueryKeys,
	type VoiceProfile
} from '@openpost/query-catalog';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import VoiceProfiles from './voice-profiles.svelte';
import '../../../routes/layout.css';

const workspaceId = 'voices';
const founder: VoiceProfile = {
	id: 'founder',
	name: 'Founder',
	workspace_id: workspaceId,
	is_default: false,
	revision: 3,
	schema_version: 1,
	assigned_account_ids: null,
	created_at: '2026-01-01T10:00:00Z',
	updated_at: '2026-01-01T10:00:00Z',
	definition: {}
};
const team = { ...founder, id: 'team', name: 'Team', is_default: true };
const saved = { ...founder, name: 'Personal', revision: 4 };
const key = voiceProfileQueryKeys.list(workspaceId);

afterEach(() => {
	cleanup();
	workspaceCtx.currentWorkspace = null;
	queryClient.clear();
	vi.restoreAllMocks();
});

function selectWorkspace() {
	workspaceCtx.currentWorkspace = {
		id: workspaceId,
		name: 'Studio',
		avatar_url: '',
		color: '',
		created_at: founder.created_at,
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
}

async function editFounder() {
	selectWorkspace();
	queryClient.setQueryData(key, [founder, team]);
	queryClient.setQueryData(openPostQueryKeys.accounts(workspaceId), []);
	vi.spyOn(voiceProfileQueryAPI, 'listVoiceProfiles').mockResolvedValue([saved, team]);
	await render(
		VoiceProfiles,
		{ workspaceId },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await page.getByRole('button', { name: /Founder/ }).click();
	await page.getByLabelText('Name', { exact: true }).fill('Personal');
}

it('never carries an example or name to another workspace, even while saving', async () => {
	selectWorkspace();
	for (const id of [workspaceId, 'second']) {
		queryClient.setQueryData(voiceProfileQueryKeys.list(id), []);
		queryClient.setQueryData(openPostQueryKeys.accounts(id), []);
	}
	const save = Promise.withResolvers<Response>();
	vi.spyOn(client, 'POST').mockImplementation(async () => ({
		data: founder,
		response: await save.promise
	}));
	const screen = await render(
		VoiceProfiles,
		{ workspaceId },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	const text = page.getByLabelText('Your post');
	const name = page.getByLabelText('Name', { exact: true });
	await text.fill('Private example');
	await name.fill('Personal');
	await userEvent.keyboard('{Enter}');
	await expect.element(name).toBeDisabled();
	workspaceCtx.currentWorkspace = { ...workspaceCtx.currentWorkspace!, id: 'second' };
	await screen.rerender({ workspaceId: 'second' });
	save.resolve(new Response());
	await expect.element(text).toHaveValue('');
	await expect.element(name).toHaveValue('');
	await expect.element(text).toBeEnabled();
});

it('keeps unsaved edits in a second voice when the first save finishes', async () => {
	const save = Promise.withResolvers<Response>();
	vi.spyOn(client, 'PUT').mockImplementation(async () => ({
		data: saved,
		response: await save.promise
	}));
	await editFounder();
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await page.getByRole('button', { name: 'Close', exact: true }).click();
	await page.getByRole('button', { name: /Team/ }).click();
	const name = page.getByLabelText('Name', { exact: true });
	await name.fill('Team draft');
	save.resolve(new Response());
	await expect.poll(() => queryClient.getQueryData(key)).toEqual([saved, team]);
	await expect.element(name).toHaveValue('Team draft');
	await expect.element(name).toHaveFocus();
});

it('retries from the saved revision if setting the default fails', async () => {
	const put = vi.spyOn(client, 'PUT').mockResolvedValue({ data: saved, response: new Response() });
	vi.spyOn(client, 'POST')
		.mockRejectedValueOnce(new Error('Offline'))
		.mockResolvedValue({ data: { ...saved, is_default: true }, response: new Response() });
	await editFounder();
	await page.getByRole('switch').click();
	const submit = page.getByRole('button', { name: 'Save', exact: true });
	vi.spyOn(console, 'error').mockImplementationOnce(() => {});
	await submit.click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	expect(queryClient.getQueryData(key)).toEqual([saved, team]);
	await page.getByLabelText('Name', { exact: true }).fill('My voice');
	await submit.click();
	expect(put).toHaveBeenLastCalledWith(
		'/voice-profiles/{id}',
		expect.objectContaining({
			body: expect.objectContaining({ name: 'My voice', expected_revision: 4 })
		})
	);
});
