import { m } from '#lib/paraglide/messages.js';
import type { PublicProfileQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createPublicProfileQueryAPI(transport: QueryTransport): PublicProfileQueryAPI {
	return {
		async getPublicProfile(username, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_public_profile(),
				request: (requestSignal) =>
					transport.GET('/public/profiles/{username}', {
						params: { path: { username } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const publicProfileQueryAPI = createPublicProfileQueryAPI(client);
