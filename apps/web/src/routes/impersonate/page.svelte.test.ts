import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import Impersonate from './+page.svelte';

const initialURL = location.href;
const initialState = history.state;

afterEach(() => {
	cleanup();
	history.replaceState(initialState, '', initialURL);
	vi.restoreAllMocks();
});

it('removes the one-time code before checking the session and leaves it unused after navigation', async () => {
	history.replaceState({ key: 'link' }, '', '/impersonate#code=one-time');
	const ready = Promise.withResolvers<void>();
	const initialize = vi.spyOn(auth, 'initialize').mockReturnValue(ready.promise);
	const consume = vi
		.spyOn(client, 'POST')
		.mockRejectedValue(new Error('Should not consume this code'));
	const screen = await render(Impersonate);
	expect(initialize).toHaveBeenCalledOnce();
	expect(location.hash).toBe('');
	expect(history.state).toEqual({ key: 'link' });
	await screen.unmount();
	history.replaceState({ key: 'next' }, '', '/login#code=another');
	ready.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(location.pathname).toBe('/login');
	expect(consume).not.toHaveBeenCalled();
});
