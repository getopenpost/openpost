import { m } from '#lib/paraglide/messages.js';
import { client } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { queryGET } from './transport';
import {
	mentionLookupQueryOptions,
	runWithCallerAbort,
	type MentionLookupQueryAPI
} from '@openpost/query-catalog';
const lookupAPI: MentionLookupQueryAPI = {
	async lookupMentions(_workspaceId, accountId, query, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.load_failed_mentions(),
			request: (requestSignal) =>
				client.GET('/accounts/{account_id}/mentions', {
					params: { path: { account_id: accountId }, query: { query } },
					signal: requestSignal
				})
		});
		return { ...data, candidates: data.candidates ?? [] };
	}
};
export function lookupComposerMentions(
	workspaceId: string,
	accountId: string,
	query: string,
	signal: AbortSignal,
	minimumQueryLength = 2
) {
	return runWithCallerAbort(signal, () =>
		queryClient.query(
			mentionLookupQueryOptions(lookupAPI, workspaceId, accountId, query, minimumQueryLength)
		)
	).then((page) => page.candidates);
}
