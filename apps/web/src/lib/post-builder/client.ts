import type { components } from '@openpost/api-contract';
import { applyAPIRequestHeaders, client } from '#lib/api/client.ts';
import { ApiProblem } from '#lib/errors.ts';
import { queryTransportRequest } from '#lib/query/transport.ts';
import type { ScreenshotDocument } from '@openpost/query-catalog';

export interface PublicationBuildMediaPlan {
	treatment: string;
	role: string;
	brief: string;
	source_ref?: string;
	template_id?: string;
	document?: ScreenshotDocument | null;
	alt_text?: string;
}

export interface PublicationBuildDirection {
	outcome?: string;
	audience?: string;
	angle?: string;
	tone_adjustment?: string;
	media_preference?: string;
}

export interface PublicationBuildAngle {
	id: string;
	label: string;
	hook: string;
	thesis: string;
	approach: string;
	objective: string;
	desired_reaction: string;
	evidence: string;
	media: PublicationBuildMediaPlan;
	build_direction: PublicationBuildDirection;
}

export interface PublicationOpportunity {
	id: string;
	title: string;
	why_it_fits: string;
	why_now: string;
	signal_date: string;
	hook: string;
	angles: Array<{
		id: string;
		label: string;
		thesis: string;
		approach: string;
	}>;
	platform_treatments: Array<{
		platform: string;
		objective: string;
		format: string;
		rationale: string;
		media: string;
	}>;
}

export interface PublicationBuildAsset {
	media_id: string;
	role: 'context' | 'evidence' | 'artifact';
	may_publish: boolean;
}

export interface PublicationBuildRequest {
	series_count?: number;
	option_count?: 0 | 4;
	workspace_id: string;
	idea: string;
	account_ids: string[];
	social_set_id?: string;
	voice_profile_id?: string;
	context_urls?: string[];
	context_notes?: string;
	context_may_publish?: boolean;
	assets?: PublicationBuildAsset[];
	direction?: PublicationBuildDirection;
	destination_policy?: 'recommend' | 'require_all';
}

export interface PublicationBuildDestinationPlan {
	account_id: string;
	platform: string;
	objective: string;
	archetype: string;
	output_profile: string;
	preview: string;
	segments: Array<{ body: string; title?: string; description?: string }>;
	media: PublicationBuildMediaPlan;
	warnings?: string[];
	follow_up_notes?: string[];
}

export interface PublicationBuildResult {
	series?: components['schemas']['SeriesConcept'][];
	sources?: Array<{
		id: string;
		kind: string;
		label: string;
		mime_type?: string;
		publishable: boolean;
	}>;
	options?: PublicationPostOption[];
	canonical_text: string;
	direction: {
		thesis: string;
		outcome: string;
		audience: string;
		angle: string;
		route: string;
		media: PublicationBuildMediaPlan;
	};
	destinations: PublicationBuildDestinationPlan[];
	skipped?: Array<{ account_id: string; platform: string; reason: string }>;
	review_flags?: Array<{
		account_id?: string;
		field: string;
		severity: string;
		message: string;
	}>;
}

export interface PublicationPostOption extends Omit<PublicationBuildResult, 'options'> {
	id: string;
	label: string;
}

export interface PublicationBuild {
	series_origin?: components['schemas']['SeriesOrigin'];
	id: string;
	workspace_id: string;
	publication_id?: string;
	state: 'queued' | 'building' | 'ready' | 'committed' | 'failed' | 'cancelled';
	phase:
		| 'queued'
		| 'sources'
		| 'directing'
		| 'drafting'
		| 'reviewing'
		| 'ready'
		| 'committing'
		| 'committed'
		| 'failed'
		| 'cancelled';
	revision: number;
	result?: PublicationBuildResult;
	error_code?: string;
	error_message?: string;
	updated_at: string;
	context_urls?: string[];
	assets?: PublicationBuildAsset[];
	social_set_id?: string;
	voice_profile_id?: string;
	input?: {
		idea: string;
		sources?: Array<{ id: string; text?: string; publishable?: boolean }>;
		direction?: PublicationBuildDirection;
		destinations: Array<{ account_id: string }>;
		option_count?: number;
		series_count?: number;
	};
}

export async function commitPublicationOption(
	buildId: string,
	optionId: string,
	media: Array<{ account_id: string; media_id: string }>,
	option: PublicationPostOption,
	revision: number
) {
	const result = await client.POST('/publication-builds/{id}/options/{option_id}/commit', {
		params: { path: { id: buildId, option_id: optionId } },
		body: {
			expected_revision: revision,
			media,
			edits: option.destinations.map((destination) => ({
				account_id: destination.account_id,
				segments: destination.segments,
				document: destination.media.document ?? undefined
			}))
		}
	});
	if (result.error || !result.data)
		throw postBuilderRequestError(result.error, result.response.status);
	return result.data;
}

export async function savePublicationOption(
	buildId: string,
	option: PublicationPostOption,
	revision: number
): Promise<PublicationBuild> {
	const result = await client.PUT('/publication-builds/{id}/options/{option_id}', {
		params: { path: { id: buildId, option_id: option.id } },
		body: {
			expected_revision: revision,
			edits: option.destinations.map((destination) => ({
				account_id: destination.account_id,
				segments: destination.segments,
				document: destination.media.document ?? undefined
			}))
		}
	});
	if (result.error || !result.data)
		throw postBuilderRequestError(result.error, result.response.status);
	// SAFETY: The backend enforces the same Build state and phase values as getPublicationBuild.
	return result.data as PublicationBuild;
}

// Recovered device edits are validated by the existing server mutation before
// being rendered. Never trust a stored visual document as an API response.
export function recoverPublicationOption(
	buildId: string,
	optionId: string,
	body: string
): Promise<PublicationBuild> {
	return apiMutationRequest(
		`/publication-builds/${encodeURIComponent(buildId)}/options/${encodeURIComponent(optionId)}`,
		{ method: 'PUT', body }
	);
}

type MutationMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface MutationRequestInit extends RequestInit {
	method: MutationMethod;
}

async function apiMutationRequest<T>(
	path: string,
	init: MutationRequestInit,
	signal?: AbortSignal
): Promise<T> {
	const headers = applyAPIRequestHeaders(new Headers(init.headers));
	if (init.body) headers.set('Content-Type', 'application/json');
	const response = await fetch(`/api/v1${path}`, {
		...init,
		headers,
		credentials: 'include',
		signal
	});
	if (!response.ok) {
		let problem: { detail?: string; title?: string } | undefined;
		try {
			// SAFETY: Problem responses are inspected only for optional string fields and retain a bounded fallback.
			problem = (await response.json()) as {
				detail?: string;
				title?: string;
			};
		} catch {
			// Keep the bounded fallback when the server did not return a problem document.
		}
		throw postBuilderRequestError(problem, response.status);
	}
	// SAFETY: Each endpoint wrapper fixes T to the matching generated HTTP response contract.
	return (await response.json()) as T;
}

export interface ShortenedPostText {
	text: string;
	truncated: boolean;
}

export async function shortenPostText(input: {
	workspaceId: string;
	text: string;
	platform: string;
	maxCharacters: number;
}): Promise<ShortenedPostText> {
	const result = await apiMutationRequest<ShortenedPostText>('/post-builder/shorten', {
		method: 'POST',
		body: JSON.stringify({
			workspace_id: input.workspaceId,
			text: input.text,
			platform: input.platform,
			max_characters: input.maxCharacters
		})
	});
	return { text: result.text, truncated: result.truncated };
}

export interface PublicationDiscoveryRequest {
	workspace_id: string;
	focus?: string;
	audience?: string;
	voice_profile_id?: string;
	platforms: string[];
	limit: number;
}

interface BackgroundDiscovery {
	id?: string;
	remember: (id: string) => void;
}

export async function discoverPublicationOpportunities(
	input: PublicationDiscoveryRequest,
	signal?: AbortSignal,
	background?: BackgroundDiscovery
): Promise<{ opportunities: PublicationOpportunity[] }> {
	const run = await awaitPlanningRun<{
		result?: { opportunities: PublicationOpportunity[] };
	}>(
		'/publication-opportunities/discover',
		input,
		(id, transportSignal) =>
			client.GET('/publication-opportunities/discover/{id}', {
				params: { path: { id } },
				signal: transportSignal
			}),
		signal,
		background
	);
	return { opportunities: run.result?.opportunities ?? [] };
}

export async function planPublicationAngles(
	input: PublicationBuildRequest,
	signal?: AbortSignal
): Promise<{ angles: PublicationBuildAngle[] }> {
	const run = await awaitPlanningRun<{ angles?: PublicationBuildAngle[] }>(
		'/publication-builds/angles',
		input,
		(id, transportSignal) =>
			client.GET('/publication-builds/angles/{id}', {
				params: { path: { id } },
				signal: transportSignal
			}),
		signal
	);
	return { angles: run.angles ?? [] };
}

/** Matches the Publication Builder poll interval. */
export const PLANNING_RUN_POLL_MS = 1200;

interface PlanningRun {
	id: string;
	state: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled';
	error_message?: string;
}

/**
 * An explicit cancellation stops a planning run. Scratchpad can instead
 * detach its reader on navigation and resume the same run by ID.
 */
async function awaitPlanningRun<T>(
	path: string,
	input: PublicationBuildRequest | PublicationDiscoveryRequest,
	read: (
		id: string,
		signal: AbortSignal
	) => Promise<{ data?: unknown; error?: unknown; response: Response }>,
	signal?: AbortSignal,
	background?: BackgroundDiscovery
): Promise<PlanningRun & T> {
	let run = background?.id
		? undefined
		: await apiMutationRequest<PlanningRun & T>(
				path,
				{
					method: 'POST',
					headers: { 'Idempotency-Key': crypto.randomUUID() },
					body: JSON.stringify(input)
				},
				signal
			);
	const id = run?.id ?? background?.id;
	if (!id) throw new ApiProblem(502, '');
	if (run) background?.remember(id);
	const runPath = `${path}/${encodeURIComponent(id)}`;
	try {
		while (!run || run.state === 'queued' || run.state === 'running') {
			if (run) await abortableDelay(PLANNING_RUN_POLL_MS, signal);
			const { data, error, response } = await queryTransportRequest(
				signal ?? new AbortController().signal,
				(transportSignal) => read(id, transportSignal)
			);
			if (error || !data) {
				throw postBuilderRequestError(
					// SAFETY: Problem responses are inspected only for optional string fields.
					error as { detail?: string; title?: string } | undefined,
					response.status
				);
			}
			// SAFETY: Both planning run reads return the state fields of PlanningRun plus T.
			run = data as PlanningRun & T;
		}
	} catch (cause) {
		if (signal?.aborted && !background) {
			void apiMutationRequest(`${runPath}/cancel`, { method: 'POST' }).catch(() => undefined);
		}
		throw cause;
	}
	if (run.state === 'cancelled') throw new DOMException('Planning run cancelled', 'AbortError');
	if (run.state === 'failed') throw new ApiProblem(502, run.error_message?.trim() ?? '');
	return run;
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve();
		}, milliseconds);
		const onAbort = (): void => {
			clearTimeout(timer);
			reject(new DOMException('Aborted', 'AbortError'));
		};
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

export function createPublicationBuild(
	input: PublicationBuildRequest,
	idempotencyKey: string,
	signal?: AbortSignal
): Promise<PublicationBuild> {
	return apiMutationRequest(
		'/publication-builds',
		{
			method: 'POST',
			headers: { 'Idempotency-Key': idempotencyKey },
			body: JSON.stringify(input)
		},
		signal
	);
}

export function getPublicationBuild(id: string, signal?: AbortSignal): Promise<PublicationBuild> {
	const requestSignal = signal ?? new AbortController().signal;
	return queryTransportRequest(requestSignal, (transportSignal) =>
		client.GET('/publication-builds/{id}', {
			params: { path: { id } },
			signal: transportSignal
		})
	).then(({ data, error, response }) => {
		if (error || !data) throw postBuilderRequestError(error, response.status);
		// SAFETY: PublicationBuild narrows the generated Build state and phase strings to values
		// enforced by the same backend endpoint without changing its response shape.
		return data as PublicationBuild;
	});
}

export function cancelPublicationBuild(id: string): Promise<PublicationBuild> {
	return apiMutationRequest(`/publication-builds/${encodeURIComponent(id)}/cancel`, {
		method: 'POST'
	});
}

export function retryPublicationBuild(id: string): Promise<PublicationBuild> {
	return apiMutationRequest(`/publication-builds/${encodeURIComponent(id)}/retry`, {
		method: 'POST'
	});
}

function postBuilderRequestError(
	error: { detail?: string; title?: string } | undefined,
	status: number
): Error {
	return new ApiProblem(status, error?.detail?.trim() || error?.title?.trim() || '');
}
