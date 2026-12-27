import { m } from '#lib/paraglide/messages.js';
import type { ExternalCommentSettingsQueryAPI, FeatureQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createFeatureQueryAPI(
	transport: QueryTransport
): FeatureQueryAPI & ExternalCommentSettingsQueryAPI {
	return {
		async listAccountFeatures(workspaceId, accountIds, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_features(),
				request: async (requestSignal) => {
					const result = await transport.GET('/account-features', {
						params: {
							query: { workspace_id: workspaceId, account_ids: accountIds.join(',') }
						},
						signal: requestSignal
					});
					return { ...result, data: result.error ? undefined : (result.data ?? []) };
				}
			});
			return data;
		},
		async listExternalCommentSettings(workspaceId, accountIds, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.account_setup_feature_external_comments_load_failed(),
				request: async (requestSignal) => {
					const result = await transport.GET('/external-comment-settings', {
						params: {
							query: { workspace_id: workspaceId, account_ids: accountIds.join(',') }
						},
						signal: requestSignal
					});
					const settings = Array.isArray(result.data?.settings) ? result.data.settings : [];
					return { ...result, data: result.error ? undefined : settings };
				}
			});
			return data;
		}
	};
}

export const featureQueryAPI = createFeatureQueryAPI(client);
