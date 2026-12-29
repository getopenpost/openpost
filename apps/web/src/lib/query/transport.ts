import {
	createOpenPostQueryError,
	type ActivityBucketCounts,
	type QueryPageResult
} from '@openpost/query-catalog';
import {
	captureQueryAuthorizationIdentity,
	isSessionUnauthorized,
	settleQueryUnauthorized
} from './authorization-boundary';

export interface QueryTransportResponse<T, E = unknown> {
	data?: T | null;
	error?: E;
	response: Response;
}

export interface QueryGETOptions<T> {
	signal: AbortSignal;
	fallback: string;
	request: (signal: AbortSignal) => Promise<QueryTransportResponse<T>>;
}

export async function queryTransportRequest<T, E>(
	signal: AbortSignal,
	request: (signal: AbortSignal) => Promise<QueryTransportResponse<T, E>>
): Promise<QueryTransportResponse<T, E>> {
	signal.throwIfAborted();
	const authorizationIdentity = captureQueryAuthorizationIdentity();
	const result = await request(signal);
	// A startup response can be shared with a fetch that predates this signal.
	signal.throwIfAborted();
	if (result.response && isSessionUnauthorized(result.response))
		settleQueryUnauthorized(authorizationIdentity);
	return result;
}

export async function queryGET<T>({
	signal,
	fallback,
	request
}: QueryGETOptions<T>): Promise<{ data: T; response: Response }> {
	const { data, error, response } = await queryTransportRequest(signal, request);
	if (error || data === null || data === undefined) {
		throw createOpenPostQueryError(response.status, error, fallback);
	}
	return { data, response };
}

function parseNonNegativeHeaderInt(response: Response, name: string): number | undefined {
	const raw = response.headers.get(name);
	if (raw === null || raw.trim() === '') return undefined;
	const parsed = Number(raw);
	return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseActivityBucketCounts(response: Response): ActivityBucketCounts | undefined {
	const scheduled = parseNonNegativeHeaderInt(response, 'X-Activity-Count-Scheduled');
	const published = parseNonNegativeHeaderInt(response, 'X-Activity-Count-Published');
	const failed = parseNonNegativeHeaderInt(response, 'X-Activity-Count-Failed');
	const draft = parseNonNegativeHeaderInt(response, 'X-Activity-Count-Draft');
	if (
		scheduled === undefined ||
		published === undefined ||
		failed === undefined ||
		draft === undefined
	) {
		return undefined;
	}
	return { scheduled, published, failed, draft };
}

export function queryPageResult<T>(items: T[], response: Response): QueryPageResult<T> {
	const total = Number(response.headers.get('X-Total-Count') ?? 0);
	const bucketCounts = parseActivityBucketCounts(response);
	const result: QueryPageResult<T> = {
		items,
		total: Number.isFinite(total) ? total : 0,
		nextCursor: response.headers.get('X-Next-Cursor') ?? ''
	};
	if (bucketCounts) result.bucketCounts = bucketCounts;
	return result;
}
