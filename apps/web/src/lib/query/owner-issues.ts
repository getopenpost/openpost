import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import type { operations } from '#lib/api/types.js';
import { captureQueryAuthorizationIdentity } from './authorization-boundary.ts';
import { queryGET } from './transport.ts';

export function issueQueueOptions(query: operations['list-owner-issues']['parameters']['query']) {
	return {
		queryKey: ['owner', 'issues', captureQueryAuthorizationIdentity(), 'list', query],
		gcTime: 0,
		staleTime: 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_issues_error(),
					request: (signal) => client.GET('/admin/owner/issues', { params: { query }, signal })
				})
			).data
	};
}
export function issueOptions(id: string, open: boolean) {
	return {
		queryKey: ['owner', 'issues', captureQueryAuthorizationIdentity(), 'detail', id],
		gcTime: 0,
		staleTime: 0,
		retry: false,
		enabled: open && Boolean(id),
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_issues_detail_error(),
					request: (signal) =>
						client.GET('/admin/owner/issues/{id}', { params: { path: { id } }, signal })
				})
			).data
	};
}
