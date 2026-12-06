import { m } from '#lib/paraglide/messages.js';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';
import { linkPreviewQueryOptions, type LinkPreviewQueryAPI } from '@openpost/query-catalog';

const linkPreviewAPI: LinkPreviewQueryAPI = {
	async getLinkPreview(url, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.preview_load_failed(),
			request: (requestSignal) =>
				client.GET('/link-previews', { params: { query: { url } }, signal: requestSignal })
		});
		return data;
	}
};

export function linkPreviewQuery(url: string) {
	return linkPreviewQueryOptions(linkPreviewAPI, url);
}
