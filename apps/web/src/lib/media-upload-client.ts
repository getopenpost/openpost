import { applyAPIRequestHeaders } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import type { VideoConstraint, VideoPreparationProgress } from '#lib/video/types.ts';
import type { StockMediaProvenance } from '#lib/stock-media.ts';
import { isSVGFile, rasterizeSVGToPNG } from '#lib/media/svg-rasterize.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryMediaStorage } from '#lib/query/media.ts';

export type MediaUploadResult = components['schemas']['MediaUploadResult'];

export interface UploadMediaFileOptions {
	workspaceId: string;
	file: File;
	altText?: string;
	source?:
		| 'upload'
		| 'media_copy'
		| 'image_optimization'
		| 'image_fit'
		| 'camera'
		| 'image_editor_export'
		| 'image_editor_edit'
		| 'background_removal'
		| 'stock_import'
		| 'meme_generator'
		| 'screenshot_template'
		| 'video_editor_source';
	assetKind?:
		| 'library'
		| 'brand_asset'
		| 'brand_font'
		| 'design_preview'
		| 'template_preview'
		| 'project_asset';
	projectAssetId?: string;
	retentionClass?: 'library' | 'temporary';
	tagId?: string;
	parentMediaId?: string;
	designDocumentId?: string;
	designPageId?: string;
	clientSHA256?: string;
	stockProvenance?: StockMediaProvenance;
	prepareVideo?: boolean;
	videoConstraints?: VideoConstraint[];
	onProgress?: (progress: VideoPreparationProgress) => void;
	signal?: AbortSignal;
}

type CreateMediaUploadSessionInputBody = components['schemas']['CreateMediaUploadSessionInputBody'];
type CreateMediaUploadSessionResponse = components['schemas']['CreateMediaUploadSessionResponse'];
type DirectMediaUploadTarget = components['schemas']['DirectMediaUploadTarget'];
type MultipartMediaUploadPlan = components['schemas']['MultipartMediaUploadPlan'];
type SignedMediaUploadPart = components['schemas']['SignedMediaUploadPart'];

type UploadMetadata = {
	source: NonNullable<UploadMediaFileOptions['source']>;
	assetKind: NonNullable<UploadMediaFileOptions['assetKind']>;
	retentionClass: NonNullable<UploadMediaFileOptions['retentionClass']>;
	tagId: string;
	parentMediaId: string;
	designDocumentId: string;
	designPageId: string;
	projectAssetId: string;
	clientSHA256: string;
	stockProvenance?: StockMediaProvenance;
};

interface DirectUploadPolicy {
	headers: Headers;
	isExternal: boolean;
	withCredentials: boolean;
}

interface UploadProblem {
	detail?: string;
	error?: string;
	title?: string;
}

interface StorageCapabilityResponse {
	direct_upload_supported?: boolean;
}

type UploadJSONValue = null | string | number | boolean | UploadJSONValue[] | UploadJSONObject;

interface UploadJSONObject {
	[key: string]: UploadJSONValue;
}

interface MediaMetadataResponse {
	media?: MediaUploadResult[];
}

const TRANSIENT_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_UPLOAD_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 800;
const MULTIPART_CONCURRENCY = 4;
const MULTIPART_PART_RETRIES = 3;
const MULTIPART_RETRY_BASE_DELAY_MS = 500;
// The server answers 202 while a background job verifies a large upload.
const COMPLETE_PENDING_DEFAULT_DELAY_MS = 2000;
const COMPLETE_PENDING_TIMEOUT_MS = 20 * 60 * 1000;

export class UploadRequestError extends Error {
	status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = 'UploadRequestError';
		this.status = status;
	}
}

export async function uploadMediaFile({
	workspaceId,
	file,
	altText = '',
	source = 'upload',
	assetKind = 'library',
	retentionClass = 'library',
	tagId = '',
	parentMediaId = '',
	designDocumentId = '',
	designPageId = '',
	projectAssetId = '',
	clientSHA256 = '',
	stockProvenance,
	prepareVideo = true,
	videoConstraints = [],
	onProgress,
	signal
}: UploadMediaFileOptions): Promise<MediaUploadResult> {
	let uploadFile = file;
	if (isSVGFile(file)) {
		try {
			uploadFile = await rasterizeSVGToPNG(file);
		} catch {
			throw new Error(m.media_svg_conversion_failed());
		}
	}
	if (prepareVideo && (file.type.startsWith('video/') || looksLikeVideo(file.name))) {
		const { prepareVideoForUpload } = await import('#lib/video/prepare.ts');
		const prepared = await prepareVideoForUpload(file, videoConstraints, onProgress, signal);
		uploadFile = prepared.file;
	}
	const metadata = {
		source,
		assetKind,
		retentionClass,
		tagId,
		parentMediaId,
		designDocumentId,
		designPageId,
		projectAssetId,
		clientSHA256,
		stockProvenance
	};
	if (!(await mediaStorageSupportsDirectUploads(workspaceId, signal))) {
		return uploadViaFormPost(workspaceId, uploadFile, altText, metadata, onProgress, signal);
	}
	try {
		return await uploadViaDirectSession(
			workspaceId,
			uploadFile,
			altText,
			metadata,
			onProgress,
			signal
		);
	} catch (error) {
		if (!(error instanceof Error) || !shouldUseMultipartFallback(error)) {
			throw error;
		}
		return uploadViaFormPost(workspaceId, uploadFile, altText, metadata, onProgress, signal);
	}
}

export function shouldUseMultipartFallback(error: Error): boolean {
	if (!(error instanceof UploadRequestError)) {
		return false;
	}
	if (error.status === 404 || error.status === 405) {
		return true;
	}
	return error.message.toLowerCase().includes('direct media upload sessions require s3 storage');
}

export function isTransientUploadError(error: unknown): boolean {
	if (error instanceof UploadRequestError) {
		return TRANSIENT_STATUSES.has(error.status);
	}
	if (error instanceof DOMException && error.name === 'AbortError') {
		return false;
	}
	return error instanceof TypeError;
}

export async function withUploadRetry<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	let lastError: unknown;
	for (let attempt = 0; attempt <= MAX_UPLOAD_RETRIES; attempt++) {
		if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
		try {
			return await fn();
		} catch (error) {
			lastError = error;
			if (attempt >= MAX_UPLOAD_RETRIES || !isTransientUploadError(error)) throw error;
			await abortableDelay(RETRY_BASE_DELAY_MS * Math.pow(2, attempt), signal);
		}
	}
	throw lastError;
}

async function fetchWithUploadRetry(
	fn: () => Promise<Response>,
	signal?: AbortSignal
): Promise<Response> {
	for (let attempt = 0; attempt <= MAX_UPLOAD_RETRIES; attempt++) {
		const response = await withUploadRetry(fn, signal);
		if (!TRANSIENT_STATUSES.has(response.status) || attempt >= MAX_UPLOAD_RETRIES) {
			return response;
		}
		const retryAfter = response.headers.get('Retry-After');
		const delayMs = retryAfter
			? Math.min(retryAfterMilliseconds(retryAfter), 10_000)
			: RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
		await abortableDelay(delayMs, signal);
	}
	// Unreachable: the loop returns on attempt === MAX_UPLOAD_RETRIES.
	return fn();
}

export function directUploadSupportedFromStorageResponse(
	value: StorageCapabilityResponse
): boolean {
	return value.direct_upload_supported !== false;
}

export function directUploadHeadersForBrowser(headers: Record<string, string>): Headers {
	const directHeaders = new Headers();
	for (const [key, value] of Object.entries(headers)) {
		if (!value || isForbiddenBrowserUploadHeader(key)) {
			continue;
		}
		directHeaders.set(key, value);
	}
	return directHeaders;
}

export function directUploadRequestPolicy(
	uploadURL: string,
	returnedHeaders: Record<string, string>,
	openPostHeaders: Headers
): DirectUploadPolicy {
	const headers = directUploadHeadersForBrowser(returnedHeaders);
	const isExternal = !uploadURL.startsWith('/') || uploadURL.startsWith('//');
	if (isExternal) {
		for (const sensitiveHeader of ['Authorization', 'Cookie', 'Proxy-Authorization']) {
			headers.delete(sensitiveHeader);
		}
	} else {
		for (const [key, value] of openPostHeaders) {
			if (!headers.has(key)) headers.set(key, value);
		}
	}
	return { headers, isExternal, withCredentials: !isExternal };
}

export function normalizedUploadErrorMessage(
	body: string,
	contentType: string | null,
	fallback: string,
	status: number
): string {
	const fallbackWithStatus = status > 0 ? `${fallback} (${status})` : fallback;
	const trimmed = body.trim();
	if (!trimmed) return fallbackWithStatus;
	const looksLikeJSON =
		(contentType ?? '').toLowerCase().includes('json') || trimmed.startsWith('{');
	if (!looksLikeJSON) return trimmed;
	try {
		const problem = parseUploadProblem(JSON.parse(trimmed));
		for (const value of [problem.detail, problem.error, problem.title]) {
			if (typeof value === 'string' && value.trim()) return value.trim();
		}
	} catch {
		// Invalid JSON is an invalid problem response, not useful user-facing copy.
	}
	return fallbackWithStatus;
}

async function mediaStorageSupportsDirectUploads(
	workspaceId: string,
	signal?: AbortSignal
): Promise<boolean> {
	try {
		return directUploadSupportedFromStorageResponse(await queryMediaStorage(workspaceId, signal));
	} catch {
		if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
		return true;
	}
}

async function uploadViaDirectSession(
	workspaceId: string,
	file: File,
	altText: string,
	metadata: UploadMetadata,
	onProgress?: (progress: VideoPreparationProgress) => void,
	signal?: AbortSignal
): Promise<MediaUploadResult> {
	onProgress?.({ stage: 'uploading', fraction: 0, message: 'Starting upload' });
	const sessionIdempotencyKey = crypto.randomUUID();
	const sessionResp = await fetchWithUploadRetry(() => {
		const headers = apiHeaders(true);
		headers.set('Idempotency-Key', sessionIdempotencyKey);
		return fetch(apiURL('/media/upload-session'), {
			method: 'POST',
			credentials: 'include',
			headers,
			signal,
			body: JSON.stringify({
				...createUploadSessionBody(workspaceId, file, altText, metadata),
				accept_multipart: true
			})
		});
	}, signal);
	if (!sessionResp.ok) {
		throw await uploadErrorFromResponse(sessionResp, 'Failed to create upload session');
	}

	const session = parseUploadSessionResponse(await sessionResp.json());
	if (session.deduped) {
		onProgress?.({
			stage: 'finalizing',
			fraction: 1,
			message: 'Existing media reused'
		});
		const dedupedResult: MediaUploadResult = {
			id: session.media_id,
			mime_type: file.type || 'application/octet-stream',
			url: `/media/${session.media_id}`,
			size: file.size,
			deduped: true,
			alt_text: altText,
			original_filename: file.name,
			source: metadata.source,
			asset_kind: metadata.assetKind,
			retention_class: metadata.retentionClass,
			processing_status: 'ready',
			processing_progress: 100,
			analysis_status: 'ready'
		};
		return dedupedResult;
	}
	const isMultipart = session.upload.mode === 'multipart' && Boolean(session.upload.multipart);
	const abortURL = `/media/upload-session/${encodeURIComponent(session.media_id)}/abort`;
	let completed = false;
	try {
		if (isMultipart && session.upload.multipart) {
			await uploadMultipartParts(workspaceId, file, session.upload.multipart, onProgress, signal);
		} else {
			const uploadRequest = directUploadRequestPolicy(
				session.upload.url,
				session.upload.headers ?? {},
				apiHeaders(false)
			);
			const uploadHeaders = uploadRequest.headers;
			if (!uploadHeaders.has('Content-Type') && file.type) {
				uploadHeaders.set('Content-Type', file.type);
			}
			await withUploadRetry(() =>
				putBlobWithProgress(
					uploadRequest.isExternal ? session.upload.url : apiURL(session.upload.url),
					session.upload.method || 'PUT',
					uploadHeaders,
					file,
					uploadRequest.withCredentials,
					(fraction) =>
						onProgress?.({
							stage: 'uploading',
							fraction,
							message: 'Uploading video'
						}),
					signal
				)
			);
		}

		onProgress?.({
			stage: 'finalizing',
			fraction: 0,
			message: 'Finalizing upload',
			indeterminate: true
		});
		const completeResp = await completeUploadSession(session.complete_url, workspaceId, signal);
		if (!completeResp.ok) {
			throw await uploadErrorFromResponse(completeResp, 'Failed to finalize media upload');
		}
		completed = true;
		const result = parseMediaUploadResult(await completeResp.json());
		return waitForVideoProcessing(workspaceId, result, onProgress, signal);
	} catch (error) {
		if (!completed && !isMultipart) {
			await abortMultipartUpload(workspaceId, abortURL);
		}
		throw error;
	}
}

/**
 * Completes a direct upload. While the server verifies a large upload in the
 * background it answers 202, and the call repeats after Retry-After.
 */
export async function completeUploadSession(
	completeURL: string,
	workspaceId: string,
	signal?: AbortSignal
): Promise<Response> {
	const deadline = Date.now() + COMPLETE_PENDING_TIMEOUT_MS;
	for (;;) {
		const response = await fetchWithUploadRetry(
			() =>
				fetch(apiURL(completeURL), {
					method: 'POST',
					credentials: 'include',
					headers: apiHeaders(true),
					signal,
					body: JSON.stringify({ workspace_id: workspaceId, accept_pending: true })
				}),
			signal
		);
		if (response.status !== 202) return response;
		if (Date.now() >= deadline) {
			throw new UploadRequestError(
				'The upload is still being verified. Try again in a few minutes.',
				202
			);
		}
		await abortableDelay(retryAfterMilliseconds(response.headers.get('Retry-After')), signal);
	}
}

function retryAfterMilliseconds(header: string | null): number {
	const seconds = Number(header);
	if (!header || !Number.isFinite(seconds) || seconds <= 0)
		return COMPLETE_PENDING_DEFAULT_DELAY_MS;
	return Math.min(seconds, 60) * 1000;
}

async function uploadMultipartParts(
	workspaceId: string,
	file: File,
	plan: MultipartMediaUploadPlan,
	onProgress?: (progress: VideoPreparationProgress) => void,
	signal?: AbortSignal
): Promise<void> {
	// Internal controller so one fatal part failure cancels its siblings.
	const controller = new AbortController();
	const forwardAbort = () => controller.abort();
	if (signal?.aborted) controller.abort();
	signal?.addEventListener('abort', forwardAbort, { once: true });
	const innerSignal = controller.signal;

	const signedParts = new Map<number, Promise<SignedMediaUploadPart>>();
	const loadedBytes = new Array<number>(plan.part_count).fill(0);
	const partRange = (partNumber: number) => {
		const start = (partNumber - 1) * plan.part_size;
		return { start, end: Math.min(start + plan.part_size, file.size) };
	};
	const reportProgress = () => {
		let loaded = 0;
		for (const bytes of loadedBytes) loaded += bytes;
		const fraction = file.size > 0 ? Math.min(1, loaded / file.size) : 1;
		onProgress?.({ stage: 'uploading', fraction, message: 'Uploading video' });
	};
	const requestSigning = (partNumbers: number[]): Promise<SignedMediaUploadPart[]> =>
		withUploadRetry(async () => {
			const response = await fetch(apiURL(plan.parts_url), {
				method: 'POST',
				credentials: 'include',
				headers: apiHeaders(true),
				signal: innerSignal,
				body: JSON.stringify({
					workspace_id: workspaceId,
					part_numbers: partNumbers
				})
			});
			if (!response.ok)
				throw await uploadErrorFromResponse(response, 'Failed to sign upload parts');
			return parseSignedParts(await response.json());
		}, innerSignal);
	// Signs the requested part together with the next unsigned parts, in one batch.
	const signPart = (partNumber: number, force: boolean): Promise<SignedMediaUploadPart> => {
		const existing = signedParts.get(partNumber);
		if (existing && !force) return existing;
		const batch = [partNumber];
		if (!force) {
			for (
				let next = partNumber + 1;
				next <= plan.part_count && batch.length < plan.max_parts_per_request;
				next++
			) {
				if (!signedParts.has(next)) batch.push(next);
			}
		}
		const request = requestSigning(batch);
		for (const number of batch) {
			const signed = request.then((parts) => {
				const part = parts.find((candidate) => candidate.part_number === number);
				if (!part) throw new UploadRequestError('The part signing response was incomplete', 0);
				return part;
			});
			signed.catch(() => signedParts.delete(number));
			signedParts.set(number, signed);
		}
		return signedParts.get(partNumber)!;
	};
	const putPart = async (partNumber: number, part: SignedMediaUploadPart) => {
		const { start, end } = partRange(partNumber);
		const request = directUploadRequestPolicy(part.url, part.headers ?? {}, apiHeaders(false));
		try {
			await putBlobWithProgress(
				request.isExternal ? part.url : apiURL(part.url),
				part.method || 'PUT',
				request.headers,
				file.slice(start, end),
				request.withCredentials,
				(fraction) => {
					loadedBytes[partNumber - 1] = fraction * (end - start);
					reportProgress();
				},
				innerSignal
			);
		} catch (error) {
			loadedBytes[partNumber - 1] = 0;
			throw error;
		}
		loadedBytes[partNumber - 1] = end - start;
		reportProgress();
	};
	const uploadPart = async (partNumber: number) => {
		let retries = 0;
		let resigned = false;
		let part = await signPart(partNumber, false);
		for (;;) {
			assertUploadNotAborted(innerSignal);
			try {
				await putPart(partNumber, part);
				return;
			} catch (error) {
				if (innerSignal.aborted || !(error instanceof UploadRequestError)) throw error;
				if (error.status === 403 && !resigned) {
					resigned = true;
					part = await signPart(partNumber, true);
					continue;
				}
				const transient = error.status === 0 || TRANSIENT_STATUSES.has(error.status);
				if (!transient || retries >= MULTIPART_PART_RETRIES) throw error;
				await abortableDelay(MULTIPART_RETRY_BASE_DELAY_MS * Math.pow(2, retries), innerSignal);
				retries++;
			}
		}
	};

	let nextPart = 1;
	const worker = async () => {
		while (nextPart <= plan.part_count && !innerSignal.aborted) {
			await uploadPart(nextPart++);
		}
	};
	const workers = Array.from({ length: Math.min(MULTIPART_CONCURRENCY, plan.part_count) }, () =>
		worker().catch((error) => {
			controller.abort();
			throw error;
		})
	);
	try {
		await Promise.all(workers);
		assertUploadNotAborted(signal);
	} catch (error) {
		controller.abort();
		await Promise.allSettled(workers);
		await abortMultipartUpload(workspaceId, plan.abort_url);
		throw error;
	} finally {
		signal?.removeEventListener('abort', forwardAbort);
	}
}

// Best effort: a failed abort call must never mask the original upload error.
async function abortMultipartUpload(workspaceId: string, abortURL: string): Promise<void> {
	try {
		await fetch(apiURL(abortURL), {
			method: 'POST',
			credentials: 'include',
			headers: apiHeaders(true),
			body: JSON.stringify({ workspace_id: workspaceId })
		});
	} catch {
		// The server expires abandoned sessions on its own.
	}
}

async function uploadViaFormPost(
	workspaceId: string,
	file: File,
	altText: string,
	metadata: UploadMetadata,
	onProgress?: (progress: VideoPreparationProgress) => void,
	signal?: AbortSignal
): Promise<MediaUploadResult> {
	const formData = new FormData();
	formData.append('file', file);
	formData.append('workspace_id', workspaceId);
	if (altText) {
		formData.append('alt_text', altText);
	}
	formData.append('source', metadata.source);
	formData.append('asset_kind', metadata.assetKind);
	formData.append('retention_class', metadata.retentionClass);
	if (metadata.tagId) formData.append('tag_id', metadata.tagId);
	if (metadata.parentMediaId) formData.append('parent_media_id', metadata.parentMediaId);
	if (metadata.designDocumentId) formData.append('design_document_id', metadata.designDocumentId);
	if (metadata.designPageId) formData.append('design_page_id', metadata.designPageId);
	if (metadata.projectAssetId) formData.append('project_asset_id', metadata.projectAssetId);
	if (metadata.clientSHA256) formData.append('client_sha256', metadata.clientSHA256);
	if (metadata.stockProvenance) {
		formData.append('stock_provenance', JSON.stringify(metadata.stockProvenance));
	}

	onProgress?.({ stage: 'uploading', fraction: 0, message: 'Starting upload' });
	const response = await uploadFormWithProgress(
		apiURL('/media/upload'),
		formData,
		(fraction) =>
			onProgress?.({
				stage: 'uploading',
				fraction,
				message: 'Uploading video'
			}),
		signal
	);
	return waitForVideoProcessing(workspaceId, response, onProgress, signal);
}

function createUploadSessionBody(
	workspaceId: string,
	file: File,
	altText: string,
	metadata: UploadMetadata
): CreateMediaUploadSessionInputBody {
	const body: CreateMediaUploadSessionInputBody = {
		workspace_id: workspaceId,
		filename: file.name,
		mime_type: file.type || 'application/octet-stream',
		size: file.size,
		source: metadata.source,
		asset_kind: metadata.assetKind,
		retention_class: metadata.retentionClass
	};
	if (altText) body.alt_text = altText;
	if (metadata.tagId) body.tag_id = metadata.tagId;
	if (metadata.parentMediaId) body.parent_media_id = metadata.parentMediaId;
	if (metadata.designDocumentId) body.design_document_id = metadata.designDocumentId;
	if (metadata.designPageId) body.design_page_id = metadata.designPageId;
	if (metadata.projectAssetId) body.project_asset_id = metadata.projectAssetId;
	if (metadata.clientSHA256) body.client_sha256 = metadata.clientSHA256;
	if (metadata.stockProvenance) body.stock_provenance = metadata.stockProvenance;
	return body;
}

function parseUploadProblem(value: unknown): UploadProblem {
	if (!isUploadRecord(value)) return {};
	return {
		detail: parseOptionalString(value.detail),
		error: parseOptionalString(value.error),
		title: parseOptionalString(value.title)
	};
}

function parseUploadSessionResponse(value: unknown): CreateMediaUploadSessionResponse {
	if (!isUploadRecord(value))
		throw new UploadRequestError('The upload session response was invalid', 0);
	const completeURL = parseRequiredString(value.complete_url, 'complete_url');
	const deduped = parseRequiredBoolean(value.deduped, 'deduped');
	const mediaID = parseRequiredString(value.media_id, 'media_id');
	const upload = parseDirectMediaUploadTarget(value.upload);
	return { complete_url: completeURL, deduped, media_id: mediaID, upload };
}

function parseDirectMediaUploadTarget(value: unknown): DirectMediaUploadTarget {
	if (!isUploadRecord(value))
		throw new UploadRequestError('The upload target response was invalid', 0);
	const mode = value.mode === 'multipart' ? 'multipart' : 'single';
	const target: DirectMediaUploadTarget = {
		expires_at: parseRequiredString(value.expires_at, 'upload.expires_at'),
		headers: parseStringHeaders(value.headers),
		method: parseRequiredString(value.method, 'upload.method'),
		mode,
		object_key: parseRequiredString(value.object_key, 'upload.object_key'),
		url: parseRequiredString(value.url, 'upload.url')
	};
	if (mode === 'multipart') target.multipart = parseMultipartPlan(value.multipart);
	return target;
}

function parseMultipartPlan(value: unknown): MultipartMediaUploadPlan {
	if (!isUploadRecord(value))
		throw new UploadRequestError('The multipart upload plan response was invalid', 0);
	const plan: MultipartMediaUploadPlan = {
		abort_url: parseRequiredString(value.abort_url, 'upload.multipart.abort_url'),
		max_parts_per_request: parsePositiveInteger(
			value.max_parts_per_request,
			'upload.multipart.max_parts_per_request'
		),
		part_count: parsePositiveInteger(value.part_count, 'upload.multipart.part_count'),
		part_size: parsePositiveInteger(value.part_size, 'upload.multipart.part_size'),
		parts_url: parseRequiredString(value.parts_url, 'upload.multipart.parts_url')
	};
	return plan;
}

function parsePositiveInteger(value: unknown, field: string): number {
	const number = parseRequiredNumber(value, field);
	if (Number.isInteger(number) && number > 0) return number;
	throw new UploadRequestError(`The upload response field ${field} was invalid`, 0);
}

function parseSignedParts(value: unknown): SignedMediaUploadPart[] {
	if (!isUploadRecord(value) || !Array.isArray(value.parts))
		throw new UploadRequestError('The part signing response was invalid', 0);
	return value.parts.map((part) => {
		if (!isUploadRecord(part))
			throw new UploadRequestError('The part signing response was invalid', 0);
		return {
			expires_at: parseOptionalString(part.expires_at) ?? '',
			headers: parseStringHeaders(part.headers),
			method: parseOptionalString(part.method) ?? 'PUT',
			part_number: parsePositiveInteger(part.part_number, 'parts.part_number'),
			size: parseRequiredNumber(part.size, 'parts.size'),
			url: parseRequiredString(part.url, 'parts.url')
		};
	});
}

function parseStringHeaders(value: unknown): DirectMediaUploadTarget['headers'] {
	if (!isUploadRecord(value)) return {};
	const headers: DirectMediaUploadTarget['headers'] = {};
	for (const [key, headerValue] of Object.entries(value)) {
		if (typeof headerValue === 'string') headers[key] = headerValue;
	}
	return headers;
}

function parseMediaMetadataResponse(value: unknown): MediaMetadataResponse {
	if (!isUploadRecord(value) || !Array.isArray(value.media)) return {};
	const media = value.media.map(parseMediaUploadResult);
	return { media };
}

function parseMediaUploadResult(value: unknown): MediaUploadResult {
	if (!isUploadRecord(value)) throw new UploadRequestError('The upload response was invalid', 0);
	const result: MediaUploadResult = {
		alt_text: parseOptionalString(value.alt_text) ?? '',
		analysis_status: parseOptionalString(value.analysis_status) ?? 'ready',
		asset_kind: parseOptionalString(value.asset_kind) ?? 'library',
		deduped: parseOptionalBooleanLoose(value.deduped),
		id: parseRequiredString(value.id, 'id'),
		mime_type: parseOptionalString(value.mime_type) ?? 'application/octet-stream',
		original_filename: parseOptionalString(value.original_filename) ?? '',
		processing_progress: parseOptionalNumber(value.processing_progress) ?? 100,
		processing_status: parseOptionalString(value.processing_status) ?? 'ready',
		retention_class: parseRetentionClassLoose(value.retention_class),
		size: parseOptionalNumber(value.size) ?? 0,
		source: parseOptionalString(value.source) ?? 'upload',
		url: parseRequiredString(value.url, 'url')
	};
	result.analysis_error = parseOptionalString(value.analysis_error);
	result.design_document_id = parseOptionalString(value.design_document_id);
	result.design_page_id = parseOptionalString(value.design_page_id);
	result.parent_media_id = parseOptionalString(value.parent_media_id);
	result.poster_thumbnail_url = parseOptionalString(value.poster_thumbnail_url);
	return result;
}

function parseRetentionClassLoose(value: unknown): MediaUploadResult['retention_class'] {
	if (value === 'temporary') return 'temporary';
	return 'library';
}

function parseRequiredString(value: unknown, field: string): string {
	if (typeof value === 'string') return value;
	throw new UploadRequestError(`The upload response field ${field} was invalid`, 0);
}

function parseRequiredBoolean(value: unknown, field: string): boolean {
	if (typeof value === 'boolean') return value;
	throw new UploadRequestError(`The upload response field ${field} was invalid`, 0);
}

function parseOptionalBooleanLoose(value: unknown): boolean {
	return value === true;
}

function parseRequiredNumber(value: unknown, field: string): number {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	throw new UploadRequestError(`The upload response field ${field} was invalid`, 0);
}

function parseOptionalNumber(value: unknown): number | undefined {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	return undefined;
}

function parseOptionalString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

function isUploadRecord(value: unknown): value is UploadJSONObject {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function apiURL(path: string): string {
	if (path.startsWith('http://') || path.startsWith('https://')) {
		return path;
	}
	const apiPath = path.startsWith('/api/v1/') ? path.slice('/api/v1'.length) : path;
	return `/api/v1${apiPath.startsWith('/') ? apiPath : `/${apiPath}`}`;
}

function apiHeaders(json: boolean): Headers {
	const headers = applyAPIRequestHeaders(new Headers());
	if (json) {
		headers.set('Content-Type', 'application/json');
	}
	return headers;
}

async function uploadErrorFromResponse(
	response: Response,
	fallback: string
): Promise<UploadRequestError> {
	const message = normalizedUploadErrorMessage(
		await response.text(),
		response.headers.get('Content-Type'),
		fallback,
		response.status
	);
	return new UploadRequestError(message, response.status);
}

function isForbiddenBrowserUploadHeader(header: string): boolean {
	const normalized = header.toLowerCase();
	return normalized === 'host' || normalized === 'content-length';
}

function looksLikeVideo(filename: string): boolean {
	return /\.(mp4|m4v|mov|webm|mkv|avi|mpeg|mpg)$/i.test(filename);
}

async function waitForVideoProcessing(
	workspaceId: string,
	result: MediaUploadResult,
	onProgress?: (progress: VideoPreparationProgress) => void,
	signal?: AbortSignal
): Promise<MediaUploadResult> {
	let current = result;
	if (!current.mime_type.startsWith('video/') || current.processing_status !== 'processing') {
		return result;
	}

	const deadline = Date.now() + 2 * 60 * 1000;
	while (Date.now() < deadline) {
		assertUploadNotAborted(signal);
		onProgress?.({
			stage: 'processing',
			fraction: Math.max(0, Math.min(1, (current.processing_progress ?? 0) / 100)),
			message: 'Checking video compatibility',
			indeterminate: current.processing_progress == null
		});
		await abortableDelay(650, signal);
		const params = new URLSearchParams({
			workspace_id: workspaceId,
			media_ids: current.id
		});
		const response = await fetch(apiURL(`/media/metadata?${params.toString()}`), {
			credentials: 'include',
			headers: apiHeaders(false),
			signal
		});
		if (!response.ok) throw await uploadErrorFromResponse(response, 'Failed to check video');
		const metadata = parseMediaMetadataResponse(await response.json()).media?.find(
			(item) => item.id === current.id
		);
		if (!metadata) throw new UploadRequestError('Uploaded video could not be found', 404);
		current = { ...current, ...metadata };
		if (metadata.processing_status === 'ready' && metadata.analysis_status === 'ready') {
			onProgress?.({
				stage: 'processing',
				fraction: 1,
				message: 'Video is ready'
			});
			return current;
		}
		if (metadata.processing_status === 'failed' || metadata.analysis_status === 'failed') {
			throw new UploadRequestError(
				metadata.analysis_error || 'OpenPost could not process this video',
				422
			);
		}
	}
	throw new UploadRequestError(
		'Video processing is taking longer than expected. It remains in Media and can be retried there.',
		408
	);
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}
		const timer = window.setTimeout(() => {
			signal?.removeEventListener('abort', abort);
			resolve();
		}, milliseconds);
		const abort = () => {
			window.clearTimeout(timer);
			reject(new DOMException('Aborted', 'AbortError'));
		};
		signal?.addEventListener('abort', abort, { once: true });
	});
}

function assertUploadNotAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

function putBlobWithProgress(
	url: string,
	method: string,
	headers: Headers,
	body: Blob,
	withCredentials: boolean,
	onProgress: (fraction: number) => void,
	signal?: AbortSignal
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}
		const xhr = new XMLHttpRequest();
		xhr.open(method, url);
		xhr.withCredentials = withCredentials;
		headers.forEach((value, key) => xhr.setRequestHeader(key, value));
		const abort = () => xhr.abort();
		signal?.addEventListener('abort', abort, { once: true });
		const cleanup = () => signal?.removeEventListener('abort', abort);
		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
		};
		xhr.onload = () => {
			cleanup();
			if (xhr.status >= 200 && xhr.status < 300) {
				onProgress(1);
				resolve();
				return;
			}
			reject(
				new UploadRequestError(
					normalizedUploadErrorMessage(
						xhr.responseText,
						xhr.getResponseHeader('Content-Type'),
						'Media upload failed',
						xhr.status
					),
					xhr.status
				)
			);
		};
		xhr.onerror = () => {
			cleanup();
			reject(new UploadRequestError('Network error while uploading media', 0));
		};
		xhr.onabort = () => {
			cleanup();
			reject(new DOMException('Aborted', 'AbortError'));
		};
		xhr.send(body);
	});
}

function uploadFormWithProgress(
	url: string,
	body: FormData,
	onProgress: (fraction: number) => void,
	signal?: AbortSignal
): Promise<MediaUploadResult> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new DOMException('Aborted', 'AbortError'));
			return;
		}
		const xhr = new XMLHttpRequest();
		xhr.open('POST', url);
		xhr.withCredentials = true;
		for (const [key, value] of apiHeaders(false)) xhr.setRequestHeader(key, value);
		const abort = () => xhr.abort();
		signal?.addEventListener('abort', abort, { once: true });
		const cleanup = () => signal?.removeEventListener('abort', abort);
		xhr.upload.onprogress = (event) => {
			if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
		};
		xhr.onload = () => {
			cleanup();
			if (xhr.status < 200 || xhr.status >= 300) {
				reject(
					new UploadRequestError(
						normalizedUploadErrorMessage(
							xhr.responseText,
							xhr.getResponseHeader('Content-Type'),
							'Upload failed',
							xhr.status
						),
						xhr.status
					)
				);
				return;
			}
			try {
				onProgress(1);
				resolve(parseMediaUploadResult(JSON.parse(xhr.responseText)));
			} catch {
				reject(new UploadRequestError('The upload response was invalid', xhr.status));
			}
		};
		xhr.onerror = () => {
			cleanup();
			reject(new UploadRequestError('Network error while uploading media', 0));
		};
		xhr.onabort = () => {
			cleanup();
			reject(new DOMException('Aborted', 'AbortError'));
		};
		xhr.send(body);
	});
}
