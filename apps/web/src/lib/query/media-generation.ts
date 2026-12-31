import type { components } from '@openpost/api-contract';
import {
	createOpenPostQueryError,
	mediaGenerationConnectionOptions,
	mediaGenerationKeys,
	mediaGenerationModelsOptions,
	mediaGenerationRunsOptions,
	type MediaGenerationRun
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryGET } from './transport';
import { queryClient } from './client';
import { captureQueryMutationSession, settleQueryMutationSession } from './authorization-boundary';

export type MediaGenerationRequest = components['schemas']['MediaGenerationRequest'];

export function mediaGenerationConnectionQuery(workspaceId: string) {
	return mediaGenerationConnectionOptions(async (signal) => {
		const { data } = await queryGET({
			signal,
			fallback: m.generation_load_failed(),
			request: (signal) =>
				client.GET('/media-generation/connection', {
					params: { query: { workspace_id: workspaceId } },
					signal
				})
		});
		return data;
	}, workspaceId);
}

export function mediaGenerationModelsQuery(workspaceId: string) {
	return mediaGenerationModelsOptions(async (signal) => {
		const { data } = await queryGET({
			signal,
			fallback: m.generation_load_failed(),
			request: (signal) =>
				client.GET('/media-generation/models', {
					params: { query: { workspace_id: workspaceId } },
					signal
				})
		});
		return data.models;
	}, workspaceId);
}

export function mediaGenerationRunsQuery(workspaceId: string, actorId: string) {
	return mediaGenerationRunsOptions(
		async (signal) => {
			const { data } = await queryGET({
				signal,
				fallback: m.generation_history_failed(),
				request: (signal) =>
					client.GET('/media-generations', {
						params: { query: { workspace_id: workspaceId } },
						signal
					})
			});
			return data.runs;
		},
		workspaceId,
		actorId
	);
}

/** One generation as it is now. */
export async function readMediaGeneration(
	id: string,
	signal: AbortSignal
): Promise<MediaGenerationRun> {
	const { data } = await queryGET({
		signal,
		fallback: m.generation_history_failed(),
		request: (signal) => client.GET('/media-generations/{id}', { params: { path: { id } }, signal })
	});
	return data;
}

/** Saves the workspace key, or removes it when `saved` is null. */
export async function changeMediaGenerationKey(
	workspaceId: string,
	saved: { provider: string; key: string } | null
) {
	const session = captureQueryMutationSession();
	const { error, response } =
		saved === null
			? await client.DELETE('/media-generation/connection', {
					params: { query: { workspace_id: workspaceId } }
				})
			: await client.PUT('/media-generation/connection', {
					body: { workspace_id: workspaceId, provider: saved.provider, api_key: saved.key },
					cache: 'no-store'
				});
	if (!settleQueryMutationSession(session, response))
		throw new DOMException('The signed-in account changed.', 'AbortError');
	if (!response.ok)
		throw createOpenPostQueryError(response.status, error, m.generation_key_failed());
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: mediaGenerationKeys.connection(workspaceId) }),
		// Another key can belong to another provider, with other models.
		queryClient.invalidateQueries({ queryKey: mediaGenerationKeys.models(workspaceId) })
	]);
}

export async function estimateMediaGeneration(
	request: MediaGenerationRequest,
	signal: AbortSignal
): Promise<number> {
	const { data, error, response } = await client.POST('/media-generation/estimate', {
		body: request,
		signal
	});
	if (error || !data)
		throw createOpenPostQueryError(response.status, error, m.generation_price_failed());
	return data.cost_microusd;
}

export async function createMediaGeneration(
	request: MediaGenerationRequest,
	actorId: string,
	key: string
): Promise<MediaGenerationRun> {
	const session = captureQueryMutationSession();
	const { data, error, response } = await client.POST('/media-generations', {
		params: { header: { 'Idempotency-Key': key } },
		body: request
	});
	if (!settleQueryMutationSession(session, response))
		throw new DOMException('The signed-in account changed.', 'AbortError');
	if (error || !data)
		throw createOpenPostQueryError(response.status, error, m.generation_start_failed());
	const queryKey = mediaGenerationKeys.runs(request.workspace_id, actorId);
	queryClient.setQueryData<MediaGenerationRun[]>(queryKey, (previous) => [
		data,
		...(previous ?? []).filter((run) => run.id !== data.id)
	]);
	await queryClient.invalidateQueries({ queryKey });
	return data;
}
