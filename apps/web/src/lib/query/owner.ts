import { queryOptions } from '@tanstack/svelte-query';
import { client } from '#lib/api/client.ts';
import { captureQueryAuthorizationIdentity } from './authorization-boundary.ts';
import { queryGET } from './transport.ts';
import { m } from '#lib/paraglide/messages.js';

export function overviewOptions() {
	return {
		queryKey: ['owner', 'overview', captureQueryAuthorizationIdentity()],
		gcTime: 0,
		retry: false,
		refetchInterval: 30_000,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_error(),
					request: (signal) => client.GET('/admin/owner/overview', { signal })
				})
			).data
	};
}
export function activityOptions() {
	return queryOptions({
		queryKey: ['owner', 'activity', captureQueryAuthorizationIdentity()],
		refetchInterval: (query) =>
			query.state.data?.events.some(
				(event) => event.action === 'email' && event.status === 'queued'
			)
				? 5_000
				: false,
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_error(),
					request: (signal) => client.GET('/admin/owner/audit', { signal })
				})
			).data
	});
}
