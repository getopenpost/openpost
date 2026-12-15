import { m } from '#lib/paraglide/messages.js';
import type { QueryClient } from '@tanstack/query-core';
import { openPostWorkspaceKey, type WorkspaceSettingsQueryAPI } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

function createWorkspaceSettingsQueryAPI(transport: QueryTransport): WorkspaceSettingsQueryAPI {
	return {
		async getCommentTriage(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.settings_workspace_load_failed(),
				request: (requestSignal) =>
					transport.GET('/engagement/triage', {
						params: { query: { workspace_id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getWorkspaceTeam(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.settings_team_load_failed(),
				request: (requestSignal) =>
					transport.GET('/workspaces/{id}/team', {
						params: { path: { id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listWorkspaceAccessAudit(workspaceId, limit, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_workspace_access(),
				request: (requestSignal) =>
					transport.GET('/workspaces/{id}/access-audit', {
						params: { path: { id: workspaceId }, query: { limit } },
						signal: requestSignal
					})
			});
			return data ?? [];
		},
		async getWorkspaceSetup(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_workspace_setup(),
				request: (requestSignal) =>
					transport.GET('/workspaces/{id}/setup', {
						params: { path: { id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getWorkspaceSettings(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.settings_workspace_load_failed(),
				request: (requestSignal) =>
					transport.GET('/workspaces/{id}/settings', {
						params: { path: { id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getWorkspaceDeletionPreview(workspaceId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.workspace_delete_preview_failed(),
				request: (requestSignal) =>
					transport.GET('/workspaces/{id}/deletion-preview', {
						params: { path: { id: workspaceId } },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const workspaceSettingsQueryAPI = createWorkspaceSettingsQueryAPI(client);

export function removeWorkspaceQueriesAfterAccessLoss(
	cache: Pick<QueryClient, 'removeQueries'>,
	workspaceID: string
) {
	cache.removeQueries({ queryKey: openPostWorkspaceKey(workspaceID) });
}
