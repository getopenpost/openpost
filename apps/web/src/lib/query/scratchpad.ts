import { scratchpadQueryOptions } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport.ts';

export const notesQuery = (workspaceId: string) =>
	scratchpadQueryOptions(async (query, signal) => {
		const result = await queryGET({
			signal,
			fallback: m.scratchpad_error(),
			request: (signal) => client.GET('/scratchpad', { params: { query }, signal })
		});
		return result.data;
	}, workspaceId);
