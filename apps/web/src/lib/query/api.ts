import { m } from '#lib/paraglide/messages.js';
import { type ActivityPublicationBucket, type OpenPostQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET, queryPageResult } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

interface ActivityPublicationsQuery {
	workspace_id: string;
	activity_bucket: ActivityPublicationBucket;
	limit: number;
	offset: number;
	cursor?: string;
	search?: string;
	social_account_id?: string;
}

interface FailedJobsQuery {
	workspace_id: string;
	status: 'failed';
	category: 'publishing';
	limit: number;
	offset: number;
	cursor?: string;
}

interface CalendarPublicationsQuery {
	workspace_id: string;
	calendar_from: string;
	calendar_before: string;
	limit: number;
}

export function createOpenPostQueryAPI(transport: QueryTransport): OpenPostQueryAPI {
	return {
		async listWorkspaces(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.workspace_load_failed(),
				request: (requestSignal) => transport.GET('/workspaces', { signal: requestSignal })
			});
			return data;
		},
		async getPublication(_workspaceId, publicationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_publication(),
				request: (requestSignal) =>
					transport.GET('/publications/{id}', {
						params: { path: { id: publicationId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listActivityPublications(workspaceId, bucket, page, signal) {
			const query: ActivityPublicationsQuery = {
				workspace_id: workspaceId,
				activity_bucket: bucket,
				limit: page.limit,
				offset: 0
			};
			if (page.cursor) query.cursor = page.cursor;
			if (page.search?.trim()) query.search = page.search.trim();
			if (page.accountId) query.social_account_id = page.accountId;
			const { data, response } = await queryGET({
				signal,
				fallback: m.activity_failed_posts(),
				request: (requestSignal) =>
					transport.GET('/publications', {
						params: { query },
						signal: requestSignal
					})
			});
			return queryPageResult(data, response);
		},
		async findPublicationByVersion(workspaceId, renditionId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_publication(),
				request: (requestSignal) =>
					transport.GET('/publications', {
						params: { query: { workspace_id: workspaceId, rendition_id: renditionId, limit: 1 } },
						signal: requestSignal
					})
			});
			return data?.[0] ?? null;
		},
		async listCalendarPublications(workspaceId, range, signal) {
			const query: CalendarPublicationsQuery = {
				workspace_id: workspaceId,
				calendar_from: range.from,
				calendar_before: range.before,
				limit: range.limit
			};
			const { data } = await queryGET({
				signal,
				fallback: m.calendar_failed_load(),
				request: (requestSignal) =>
					transport.GET('/publications', { params: { query }, signal: requestSignal })
			});
			return data;
		},
		async listFailedJobs(workspaceId, page, signal) {
			// Posts lists delivery records only; Inbox owns collection recovery.
			const query: FailedJobsQuery = {
				workspace_id: workspaceId,
				status: 'failed',
				category: 'publishing',
				limit: page.limit,
				offset: 0
			};
			if (page.cursor) query.cursor = page.cursor;
			const { data, response } = await queryGET({
				signal,
				fallback: m.activity_failed_jobs(),
				request: (requestSignal) =>
					transport.GET('/jobs', {
						params: { query },
						signal: requestSignal
					})
			});
			return queryPageResult(
				data.filter((job) => job.status === 'failed'),
				response
			);
		},
		async listAccounts(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.activity_failed_accounts(),
				request: (requestSignal) =>
					transport.GET('/accounts', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listSocialSets(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.social_set_load_failed(),
				request: (requestSignal) =>
					transport.GET('/social-sets', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getCapabilities(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_capabilities(),
				request: (requestSignal) => transport.GET('/capabilities', { signal: requestSignal })
			});
			return data;
		}
	};
}

export const queryAPI = createOpenPostQueryAPI(client);
