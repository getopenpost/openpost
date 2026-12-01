import { m } from '#lib/paraglide/messages.js';
import type { ExternalApplicationQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createExternalApplicationQueryAPI(
	transport: QueryTransport
): ExternalApplicationQueryAPI {
	return {
		async listInstallations(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_external_apps(),
				request: (requestSignal) =>
					transport.GET('/external-applications/installations', { signal: requestSignal })
			});
			return data;
		},
		async listAdminApplications(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_external_apps(),
				request: (requestSignal) =>
					transport.GET('/admin/external-applications', { signal: requestSignal })
			});
			return data;
		},
		async getAuthorizationRequest(clientId, redirectUri, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.cli_authorize_load_failed(),
				request: (requestSignal) =>
					transport.GET('/external-applications/oauth/request', {
						params: { query: { client_id: clientId, redirect_uri: redirectUri } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const externalApplicationQueryAPI = createExternalApplicationQueryAPI(client);
