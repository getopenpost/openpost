import { QueryClientProvider } from '@tanstack/svelte-query';
import { flushSync } from 'svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from 'vitest-browser-svelte';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { departures, departureQueryOptions } from './departures.svelte.ts';
import Chip from './departure-chip.svelte';

afterEach(() => {
	cleanup();
	departures.forget('live');
	departures.forget('pending');
	departures.enter('', '');
	workspaceCtx.currentWorkspace = null;
	auth.setUser(null);
	queryClient.clear();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

it('lets a live post leave the counter while another keeps refreshing', async () => {
	vi.useFakeTimers();
	// SAFETY: the chip reads only the actor and workspace IDs.
	await auth.setUser({ id: 'author' } as NonNullable<Parameters<typeof auth.setUser>[0]>);
	// SAFETY: the chip reads only the workspace ID.
	workspaceCtx.currentWorkspace = { id: 'studio' } as NonNullable<
		typeof workspaceCtx.currentWorkspace
	>;
	departures.enter('author', 'studio');
	const post = (id: string) => {
		const status = id === 'live' ? 'published' : 'publishing';
		// SAFETY: the counter consumes only status and destination identity.
		return {
			id,
			workspace_id: 'studio',
			status,
			renditions: [{ id, status, platform: 'x' }]
		} as Awaited<ReturnType<typeof queryAPI.getPublication>>;
	};
	vi.spyOn(queryAPI, 'getPublication').mockImplementation(async (_, id) => post(id));
	for (const id of ['live', 'pending']) {
		queryClient.setQueryData(departureQueryOptions('studio', id).queryKey, post(id));
		departures.follow(id);
	}
	render(Chip, {}, { wrapper: QueryClientProvider, wrapperProps: { client: queryClient } });
	flushSync();
	await vi.advanceTimersByTimeAsync(3000);
	expect(departures.ids).toEqual(['live', 'pending']);
	queryClient.setQueryData(departureQueryOptions('studio', 'pending').queryKey, post('pending'));
	await vi.advanceTimersByTimeAsync(2500);
	expect(departures.ids).toEqual(['pending']);
});
