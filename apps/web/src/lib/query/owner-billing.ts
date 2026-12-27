import { captureQueryAuthorizationIdentity } from './authorization-boundary.ts';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

// These are live provider reviews. Never retain one after its view closes.
const live = {
	gcTime: 0,
	staleTime: 0,
	retry: false,
	refetchOnWindowFocus: false,
	refetchOnReconnect: false
} as const;

export function ownerCouponsOptions() {
	return {
		...live,
		queryKey: ['owner-billing', captureQueryAuthorizationIdentity(), 'coupons'],
		queryFn: async ({ signal }: { signal: AbortSignal }) =>
			(
				await queryGET({
					signal,
					fallback: m.owner_billing_unavailable(),
					request: (signal) => client.GET('/admin/owner/coupons', { signal })
				})
			).data
	};
}

export function ownerSubscriptionOptions(organizationId: string) {
	return {
		...live,
		enabled: Boolean(organizationId),
		queryKey: [
			'owner-billing',
			captureQueryAuthorizationIdentity(),
			'subscription',
			organizationId
		],
		queryFn: async ({ signal }: { signal: AbortSignal }) => {
			const { data } = await queryGET({
				signal,
				fallback: m.owner_billing_unavailable(),
				request: (signal) =>
					client.GET('/admin/owner/organizations/{organization_id}/subscription', {
						params: { path: { organization_id: organizationId } },
						signal
					})
			});
			if (data.organization_id !== organizationId) throw new Error(m.owner_billing_stale());
			return data;
		}
	};
}
