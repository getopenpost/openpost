import type { PostBuilderQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';

export const postBuilderQueryAPI: PostBuilderQueryAPI = {
	async postBuilderStatus(signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.compose_rewrite_failed(),
			request: (requestSignal) => client.GET('/post-builder/status', { signal: requestSignal })
		});
		return data;
	}
};
