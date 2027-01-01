import { m } from '#lib/paraglide/messages.js';
import { collectVideoProjectSummaries, type VideoProjectQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

function createVideoProjectQueryAPI(transport: QueryTransport): VideoProjectQueryAPI {
	return {
		async listVideoProjectSummaries(workspaceId, includeTrash, signal) {
			return collectVideoProjectSummaries((cursor) =>
				queryGET({
					signal,
					fallback: m.load_failed_video_projects(),
					request: (requestSignal) =>
						transport.GET('/video-project-summaries', {
							params: { query: { workspace_id: workspaceId, include_trash: includeTrash, cursor } },
							signal: requestSignal
						})
				})
			);
		},
		async getVideoProject(workspaceId, projectId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_video_projects(),
				request: (requestSignal) =>
					transport.GET('/video-projects/{id}', {
						params: { path: { id: projectId }, query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listVideoProjectRevisions(workspaceId, projectId, signal, cursor) {
			const { data, response } = await queryGET({
				signal,
				fallback: m.load_failed_video_projects(),
				request: (requestSignal) =>
					transport.GET('/video-projects/{id}/revisions', {
						params: {
							path: { id: projectId },
							query: { workspace_id: workspaceId, cursor: cursor || undefined }
						},
						signal: requestSignal
					})
			});
			return { items: data, nextCursor: response.headers.get('X-Next-Cursor') ?? '' };
		},
		async listVideoProjectConflicts(workspaceId, projectId, signal, cursor) {
			const { data, response } = await queryGET({
				signal,
				fallback: m.load_failed_video_projects(),
				request: (requestSignal) =>
					transport.GET('/video-projects/{id}/conflicts', {
						params: {
							path: { id: projectId },
							query: { workspace_id: workspaceId, cursor: cursor || undefined }
						},
						signal: requestSignal
					})
			});
			return { items: data, nextCursor: response.headers.get('X-Next-Cursor') ?? '' };
		},
		async listVideoProjectAssets(workspaceId, projectId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_video_projects(),
				request: (requestSignal) =>
					transport.GET('/video-projects/{id}/assets', {
						params: { path: { id: projectId }, query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const videoProjectQueryAPI = createVideoProjectQueryAPI(client);
