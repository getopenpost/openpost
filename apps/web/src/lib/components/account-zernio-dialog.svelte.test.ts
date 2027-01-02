import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import AccountZernioDialog from './account-zernio-dialog.svelte';
import '../../routes/layout.css';

afterEach(() => {
	vi.restoreAllMocks();
});

const workspaceID = 'studio';
const key = () => page.getByLabelText('Zernio API key');
const button = (name: string) => page.getByRole('button', { name, exact: true });
const network = (name: string) => page.getByRole('checkbox', { name });
const done = { data: undefined, response: new Response(null, { status: 204 }) };
const saved = {
	configured: true,
	profile_id: 'p1',
	profile_name: 'Studio',
	enabled_platforms: ['instagram']
};

function setup(settings: Partial<components['schemas']['ZernioSettings']> = {}) {
	const get = vi.spyOn(client, 'GET').mockResolvedValue({
		data: {
			configured: false,
			server_key: false,
			platforms: ['instagram', 'linkedin'],
			enabled_platforms: [],
			...settings
		},
		response: new Response()
	});
	const put = vi.spyOn(client, 'PUT').mockResolvedValue(done);
	const post = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { profiles: [{ id: 'existing', name: 'Portfolio' }] },
		response: new Response()
	});
	const onChange = vi.fn();
	const onRefresh = vi.fn();
	render(AccountZernioDialog, {
		workspaceID,
		serverKey: settings.server_key ?? false,
		configured: settings.configured ?? false,
		isCurrent: () => true,
		onClose: vi.fn(),
		onChange,
		onRefresh
	});
	return { get, put, post, onChange, onRefresh };
}

it('sets up an isolated profile without listing accounts or allowing unselected networks', async () => {
	const { get, post, put, onChange } = setup();
	await expect.element(key()).toHaveAttribute('type', 'password');
	expect(get).toHaveBeenCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			params: { query: { workspace_id: workspaceID } }
		})
	);
	await key().fill('  secret  ');
	await expect.element(network('Instagram')).not.toBeChecked();
	await expect.element(network('Facebook')).not.toBeInTheDocument();
	await network('LinkedIn').click();
	await button('Save').click();
	await expect.poll(() => onChange).toHaveBeenCalledExactlyOnceWith([]);
	expect(post).not.toHaveBeenCalled();
	expect(put).toHaveBeenCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: {
				workspace_id: workspaceID,
				api_key: 'secret',
				platforms: ['linkedin']
			}
		})
	);
	await expect.element(key()).toHaveValue('');
});

it('lists profiles on request and binds the choice to the key used for lookup', async () => {
	const { post, put } = setup();
	await key().fill('first');
	await button('Use existing profile').click();
	expect(post).toHaveBeenCalledWith(
		'/accounts/zernio/profiles',
		expect.objectContaining({
			body: { workspace_id: workspaceID, api_key: 'first' }
		})
	);
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();
	await key().fill('second');
	await expect.element(button('Profile')).not.toBeInTheDocument();
	await button('Use existing profile').click();
	await button('Save').click();
	expect(put).not.toHaveBeenCalled();
	await expect.element(button('Profile')).toHaveFocus();
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();
	await network('Instagram').click();
	await button('Save').click();
	expect(put).toHaveBeenCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: {
				workspace_id: workspaceID,
				api_key: 'second',
				profile_id: 'existing',
				platforms: ['instagram']
			}
		})
	);
});

it('requires a legacy workspace to choose an existing profile for the current key', async () => {
	const { post, put } = setup({ existing_profile_required: true });
	await key().fill('first');
	const save = button('Save');
	const newProfile = page.getByText('New profile for this workspace');
	await expect.element(save).toBeDisabled();
	await expect.element(newProfile).not.toBeInTheDocument();
	await button('Use existing profile').click();
	await expect.element(button('Profile')).toBeVisible();
	await expect.element(newProfile).not.toBeInTheDocument();
	await expect.element(save).toBeDisabled();
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();
	await expect.element(save).toBeEnabled();

	await key().fill('second');
	await expect.element(save).toBeDisabled();
	await expect.element(button('Profile')).not.toBeInTheDocument();
	post.mockResolvedValueOnce({ data: { profiles: [] }, response: new Response() });
	await button('Use existing profile').click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	await expect.element(save).toBeDisabled();
	await button('Use existing profile').click();
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();
	await save.click();
	expect(put).toHaveBeenCalledExactlyOnceWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: { workspace_id: workspaceID, api_key: 'second', profile_id: 'existing', platforms: [] }
		})
	);
});

it('keeps the current imported profile when changing networks without a lookup', async () => {
	const { post, put } = setup({ ...saved, existing_profile_required: true });
	await expect.element(page.getByText('Studio')).toBeVisible();
	await network('Instagram').click();
	await expect.element(button('Save')).toBeEnabled();
	await button('Save').click();
	expect(post).not.toHaveBeenCalled();
	expect(put).toHaveBeenCalledExactlyOnceWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: { workspace_id: workspaceID, profile_id: 'p1', platforms: [] }
		})
	);
});

it('can reconnect another reserved profile after key removal using only the latest lookup', async () => {
	const { post, put } = setup({ ...saved, configured: false, existing_profile_required: true });
	post.mockResolvedValueOnce({
		data: {
			profiles: [
				{ id: 'existing', name: 'Portfolio' },
				{ id: 'p1', name: 'Studio' }
			]
		},
		response: new Response()
	});
	await key().fill('first');
	await button('Choose a profile').click();
	await expect.element(button('Profile')).toHaveTextContent('Studio');
	await expect.element(page.getByText('New profile for this workspace')).not.toBeInTheDocument();
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();

	await key().fill('second');
	await expect.element(button('Profile')).not.toBeInTheDocument();
	await expect.element(page.getByText('Studio')).toBeVisible();
	await button('Choose a profile').click();
	await expect.element(button('Save')).toBeDisabled();
	await expect.element(button('Profile')).toHaveFocus();
	await button('Profile').click();
	await page.getByRole('option', { name: 'Portfolio' }).click();
	await button('Save').click();
	expect(put).toHaveBeenCalledExactlyOnceWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: {
				workspace_id: workspaceID,
				api_key: 'second',
				profile_id: 'existing',
				platforms: ['instagram']
			}
		})
	);
});

it('lets a server-key workspace disable all new logins without changing its profile', async () => {
	const { put } = setup({ ...saved, server_key: true });
	await expect.element(network('Instagram')).toBeChecked();
	await expect.element(key()).not.toBeInTheDocument();
	await expect.element(button('Remove key')).not.toBeInTheDocument();
	await expect.element(button('Replace key')).not.toBeInTheDocument();
	await expect.element(button('Use existing profile')).not.toBeInTheDocument();
	await expect.element(button('Choose a profile')).not.toBeInTheDocument();
	network('Instagram').element().focus();
	await userEvent.keyboard(' ');
	await expect.element(network('Instagram')).not.toBeChecked();
	await button('Save').click();
	expect(put).toHaveBeenCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: { workspace_id: workspaceID, profile_id: 'p1', platforms: [] }
		})
	);
});

it('blames the key only when the key is the problem', async () => {
	const { put } = setup(saved);
	const fail = (status: number, code: string) =>
		put.mockResolvedValueOnce({
			response: new Response(null, { status }),
			error: { status, code, detail: 'echoed-secret' }
		});
	fail(424, 'provider_failing');
	await button('Save').click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Zernio is not answering');
	fail(424, 'provider_access_refused');
	await button('Save').click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('full access');
	fail(424, 'provider_sign_in_required');
	await button('Save').click();
	await expect.element(page.getByRole('alert')).toHaveTextContent('Check the key');
	expect(document.body.textContent).not.toContain('echoed-secret');
});

it('keeps rotation available after rejection and never displays upstream errors', async () => {
	const { put, onRefresh, onChange } = setup(saved);
	put
		.mockResolvedValueOnce({
			response: new Response(null, { status: 400 }),
			error: { detail: 'echoed-secret' }
		})
		.mockRejectedValueOnce(new Error('echoed-secret'));
	await button('Save').click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	expect(document.body.textContent).not.toContain('echoed-secret');
	expect(onRefresh).toHaveBeenCalledOnce();
	expect(put).toHaveBeenCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: {
				workspace_id: workspaceID,
				profile_id: 'p1',
				platforms: ['instagram']
			}
		})
	);
	await button('Replace key').click();
	await expect.element(key()).toHaveValue('');
	await key().fill('replacement');
	await button('Save').click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	expect(document.body.textContent).not.toContain('echoed-secret');
	expect(onChange).not.toHaveBeenCalled();
	await button('Save').click();
	expect(put).toHaveBeenLastCalledWith(
		'/accounts/zernio',
		expect.objectContaining({
			body: {
				workspace_id: workspaceID,
				profile_id: 'p1',
				api_key: 'replacement',
				platforms: ['instagram']
			}
		})
	);
	await expect.poll(() => onChange).toHaveBeenCalledExactlyOnceWith([]);
});

it('confirms removal of a saved key even with no enabled networks', async () => {
	const remove = vi.spyOn(client, 'DELETE').mockResolvedValue(done);
	const { onChange } = setup({ ...saved, enabled_platforms: [] });
	await button('Remove key').click();
	const confirmation = page.getByRole('dialog', {
		name: 'Remove the Zernio API key?'
	});
	await expect.element(confirmation).toBeVisible();
	expect(remove).not.toHaveBeenCalled();
	await confirmation.getByRole('button', { name: 'Remove key' }).click();
	await expect.poll(() => onChange).toHaveBeenCalledExactlyOnceWith([]);
	expect(remove).toHaveBeenCalledWith('/accounts/zernio', {
		params: { query: { workspace_id: workspaceID } }
	});
});

it('keeps network selection and save usable on a narrow phone', async () => {
	await page.viewport(320, 568);
	try {
		const { put } = setup({
			server_key: true,
			platforms: ['googlebusiness', 'instagram', 'whatsapp', 'youtube']
		});
		await network('Google Business').click();
		const panel = page.getByRole('dialog').element();
		expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
		await button('Save').click();
		expect(put).toHaveBeenCalledWith(
			'/accounts/zernio',
			expect.objectContaining({
				body: { workspace_id: workspaceID, platforms: ['googlebusiness'] }
			})
		);
	} finally {
		await page.viewport(1280, 800);
	}
});
