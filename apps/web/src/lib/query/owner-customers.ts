import { client } from '#lib/api/client.ts';
import type { operations } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { captureQueryAuthorizationIdentity } from './authorization-boundary.ts';
import { queryGET } from './transport.ts';

type DirectoryQuery = NonNullable<operations['owner-customers']['parameters']['query']>;
export type CustomerFilter = NonNullable<DirectoryQuery['filter']>;

export function customerDirectoryOptions(search: string, filter: CustomerFilter, offset: number) {
	const query = { search, filter, offset };
	return {
		queryKey: ['owner', 'customers', captureQueryAuthorizationIdentity(), query],
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_customer_directory_error(),
					request: (signal) => client.GET('/admin/owner/customers', { params: { query }, signal })
				})
			).data
	};
}

export function customerOptions(userId: string) {
	return {
		queryKey: ['owner', 'customer', captureQueryAuthorizationIdentity(), userId],
		gcTime: 0,
		retry: false,
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await queryGET({
				signal,
				fallback: m.owner_customer_unavailable(),
				request: (signal) =>
					client.GET('/admin/owner/customers/{user_id}', {
						params: { path: { user_id: userId } },
						signal
					})
			});
			if (data.person.id !== userId) throw new Error(m.owner_customer_unavailable());
			return data;
		}
	};
}
