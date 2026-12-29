import { mediaQueryKeys, type MediaStorage } from '@openpost/query-catalog';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { queryClient } from './query/client';
import {
	directUploadRequestPolicy,
	normalizedUploadErrorMessage,
	isTransientUploadError,
	withUploadRetry,
	UploadRequestError,
	uploadMediaFile
} from './media-upload-client';

describe('media-upload-client', () => {
	afterEach(() => {
		queryClient.clear();
		vi.unstubAllGlobals();
	});

	it('binds hash-deduplicated Project Asset uploads to their reservation', async () => {
		queryClient.setQueryData(mediaQueryKeys.storage('workspace-1'), {
			asset_count: 0,
			direct_upload_supported: true,
			internal_bytes: 0,
			limit_bytes: 0,
			upload_limits: {
				brand_font_bytes: 10 * 1024 * 1024,
				default_bytes: 50 * 1024 * 1024,
				video_bytes: 16 * 1024 * 1024 * 1024
			},
			used_bytes: 0
		} satisfies MediaStorage);
		let capturedRequest: RequestInit | undefined;
		const fetchMock = vi.fn((_input: RequestInfo | URL, request?: RequestInit) => {
			capturedRequest = request;
			return Promise.resolve(
				Response.json({
					media_id: 'server-media-1',
					deduped: true,
					complete_url: '/api/v1/media/upload-session/server-media-1/complete',
					upload: {
						method: 'PUT',
						url: '/api/v1/media/upload-session/server-media-1/content',
						headers: {},
						expires_at: '2026-09-05T00:00:00Z',
						object_key: 'server-media-1.mp4'
					}
				})
			);
		});
		vi.stubGlobal('fetch', fetchMock);

		await uploadMediaFile({
			workspaceId: 'workspace-1',
			file: new File(['video'], 'launch.mp4', { type: 'video/mp4' }),
			source: 'video_editor_source',
			assetKind: 'project_asset',
			retentionClass: 'temporary',
			projectAssetId: 'project-asset-1',
			clientSHA256: 'a'.repeat(64),
			prepareVideo: false
		});

		expect(capturedRequest).toBeDefined();
		expect(JSON.parse(String(capturedRequest?.body))).toMatchObject({
			asset_kind: 'project_asset',
			client_sha256: 'a'.repeat(64),
			project_asset_id: 'project-asset-1',
			retention_class: 'temporary',
			source: 'video_editor_source'
		});
	});

	it('sends OpenPost credentials only to instance-hosted upload targets', () => {
		const openPostHeaders = new Headers({
			Authorization: 'Bearer op_cli_secret',
			'X-PostHog-Distinct-ID': 'browser-user-1',
			'X-PostHog-Session-ID': 'session-1'
		});
		const internal = directUploadRequestPolicy(
			'/api/v1/media/upload-session/media-1/content',
			{ 'Content-Type': 'video/mp4' },
			openPostHeaders
		);
		expect(internal.isExternal).toBe(false);
		expect(internal.withCredentials).toBe(true);
		expect(internal.headers.get('Authorization')).toBe('Bearer op_cli_secret');
		expect(internal.headers.get('X-PostHog-Distinct-ID')).toBe('browser-user-1');
		expect(internal.headers.get('X-PostHog-Session-ID')).toBe('session-1');

		const external = directUploadRequestPolicy(
			'https://bucket.example/media-1',
			{
				Authorization: 'Bearer must-not-leak',
				Cookie: 'openpost_session=must-not-leak',
				'Content-Type': 'video/mp4',
				'x-amz-meta-workspace': 'ws-1'
			},
			openPostHeaders
		);
		expect(external.isExternal).toBe(true);
		expect(external.withCredentials).toBe(false);
		expect(external.headers.has('Authorization')).toBe(false);
		expect(external.headers.has('Cookie')).toBe(false);
		expect(external.headers.has('X-PostHog-Distinct-ID')).toBe(false);
		expect(external.headers.has('X-PostHog-Session-ID')).toBe(false);
		expect(external.headers.get('Content-Type')).toBe('video/mp4');
		expect(external.headers.get('x-amz-meta-workspace')).toBe('ws-1');

		const protocolRelative = directUploadRequestPolicy(
			'//bucket.example/media-1',
			{},
			openPostHeaders
		);
		expect(protocolRelative.isExternal).toBe(true);
		expect(protocolRelative.headers.has('Authorization')).toBe(false);
	});

	it('stops before upload work when storage capability lookup is cancelled', async () => {
		queryClient.setQueryData(mediaQueryKeys.storage('workspace-1'), {
			asset_count: 0,
			direct_upload_supported: true,
			internal_bytes: 0,
			limit_bytes: 0,
			upload_limits: {
				brand_font_bytes: 10 * 1024 * 1024,
				default_bytes: 50 * 1024 * 1024,
				video_bytes: 16 * 1024 * 1024 * 1024
			},
			used_bytes: 0
		} satisfies MediaStorage);
		const controller = new AbortController();
		const onProgress = vi.fn();
		const fetchMock = vi.fn(() => {
			throw new Error('upload network must not be entered');
		});
		vi.stubGlobal('fetch', fetchMock);
		controller.abort();

		await expect(
			uploadMediaFile({
				workspaceId: 'workspace-1',
				file: new File(['content'], 'post.txt', { type: 'text/plain' }),
				onProgress,
				signal: controller.signal
			})
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(onProgress).not.toHaveBeenCalled();
		// A pre-aborted signal skips every upload request, not just progress.
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('normalizes JSON upload problems without exposing serialized response bodies', () => {
		expect(
			normalizedUploadErrorMessage(
				JSON.stringify({
					title: 'Upload failed',
					detail: 'This image exceeds the limit.'
				}),
				'application/problem+json',
				'Upload failed',
				413
			)
		).toBe('This image exceeds the limit.');
		expect(
			normalizedUploadErrorMessage(
				JSON.stringify({ unexpected: true }),
				'application/json',
				'Upload failed',
				422
			)
		).toBe('Upload failed (422)');
		expect(
			normalizedUploadErrorMessage(
				JSON.stringify({ detail: 'Upload quota reached.' }),
				null,
				'Upload failed',
				429
			)
		).toBe('Upload quota reached.');
		expect(
			normalizedUploadErrorMessage('Temporary upload failure', 'text/plain', 'Upload failed', 503)
		).toBe('Temporary upload failure');
	});

	it('classifies transient upload errors for retry', () => {
		expect(isTransientUploadError(new UploadRequestError('server error', 500))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('bad gateway', 502))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('unavailable', 503))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('gateway timeout', 504))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('timeout', 408))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('rate limited', 429))).toBe(true);
		expect(isTransientUploadError(new UploadRequestError('not found', 404))).toBe(false);
		expect(isTransientUploadError(new UploadRequestError('bad request', 400))).toBe(false);
		expect(isTransientUploadError(new TypeError('Failed to fetch'))).toBe(true);
		expect(isTransientUploadError(new DOMException('Aborted', 'AbortError'))).toBe(false);
	});
});

describe('withUploadRetry', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('window', { setTimeout, clearTimeout });
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('retries transient failures and succeeds', async () => {
		let attempts = 0;
		const result = withUploadRetry(async () => {
			attempts++;
			if (attempts < 3) throw new UploadRequestError('server error', 500);
			return 'ok';
		});
		await vi.runAllTimersAsync();
		await expect(result).resolves.toBe('ok');
		expect(attempts).toBe(3);
	});
});

describe('S3 multipart direct upload', () => {
	const API = '/api/v1/media/upload-session/m1';
	const CONTENT = 'ABCDEFGHIJ';

	interface PartRequest {
		url: string;
		headers: Record<string, string>;
		withCredentials: boolean;
		body: Blob;
	}

	interface FakeProgressEvent {
		lengthComputable: boolean;
		loaded: number;
		total: number;
	}

	interface FakeUpload {
		onprogress: ((event: FakeProgressEvent) => void) | null;
	}

	class FakeXHR {
		static handler: (request: PartRequest, attempt: number) => number = () => 200;
		static requests: PartRequest[] = [];
		static instances: FakeXHR[] = [];
		status = 0;
		responseText = '';
		withCredentials = false;
		upload: FakeUpload = { onprogress: null };
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		onabort: (() => void) | null = null;
		aborted = false;
		hold = false;
		private url = '';
		private headers: Record<string, string> = {};
		open(_method: string, url: string) {
			this.url = url;
		}
		setRequestHeader(key: string, value: string) {
			this.headers[key] = value;
		}
		getResponseHeader() {
			return null;
		}
		abort() {
			this.aborted = true;
			this.onabort?.();
		}
		send(body: Blob) {
			const request = {
				url: this.url,
				headers: this.headers,
				withCredentials: this.withCredentials,
				body
			};
			FakeXHR.requests.push(request);
			FakeXHR.instances.push(this);
			const attempt = FakeXHR.requests.filter((r) => r.url === this.url).length;
			const status = FakeXHR.handler(request, attempt);
			if (status < 0) {
				this.hold = true;
				return;
			}
			setTimeout(() => {
				if (this.aborted) return;
				this.status = status;
				this.upload.onprogress?.({ lengthComputable: true, loaded: body.size, total: body.size });
				this.onload?.();
			}, 0);
		}
	}

	let signCalls: number[][];
	let abortCalls: number;
	let completeCalls: number;
	let signSeq: number;

	function stubFetch(maxPartsPerRequest: number) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				const body = init?.body ? JSON.parse(String(init.body)) : {};
				if (url.endsWith('/media/upload-session')) {
					expect(body.accept_multipart).toBe(true);
					return Response.json({
						media_id: 'm1',
						deduped: false,
						complete_url: `${API}/complete`,
						upload: {
							method: 'POST',
							mode: 'multipart',
							url: `${API}/parts`,
							headers: {},
							expires_at: '2026-09-05T00:00:00Z',
							object_key: 'm1.bin',
							multipart: {
								part_size: 4,
								part_count: 3,
								parts_url: `${API}/parts`,
								abort_url: `${API}/abort`,
								max_parts_per_request: maxPartsPerRequest
							}
						}
					});
				}
				if (url === `${API}/parts`) {
					signCalls.push(body.part_numbers);
					signSeq++;
					return Response.json({
						parts: body.part_numbers.map((n: number) => ({
							part_number: n,
							method: 'PUT',
							url: `https://bucket.example/m1?partNumber=${n}&sig=${signSeq}`,
							headers: {
								Host: 'bucket.example',
								'Content-Length': '4',
								Authorization: 'Bearer leak',
								'x-amz-meta': 'v'
							},
							size: 4,
							expires_at: '2026-09-05T00:00:00Z'
						}))
					});
				}
				if (url === `${API}/abort`) {
					abortCalls++;
					return new Response(null, { status: 204 });
				}
				if (url === `${API}/complete`) {
					completeCalls++;
					expect(
						new Set(FakeXHR.requests.map((r) => new URL(r.url).searchParams.get('partNumber'))).size
					).toBe(3);
					return Response.json({
						id: 'm1',
						url: '/media/m1',
						mime_type: 'application/octet-stream'
					});
				}
				throw new Error(`unexpected fetch ${url}`);
			})
		);
	}

	function upload(options: { signal?: AbortSignal } = {}) {
		return uploadMediaFile({
			workspaceId: 'ws-1',
			file: new File([CONTENT], 'big.bin', { type: 'application/octet-stream' }),
			prepareVideo: false,
			...options
		});
	}

	beforeEach(() => {
		signCalls = [];
		abortCalls = 0;
		completeCalls = 0;
		signSeq = 0;
		FakeXHR.requests = [];
		FakeXHR.instances = [];
		FakeXHR.handler = () => 200;
		vi.stubGlobal('XMLHttpRequest', FakeXHR);
		vi.stubGlobal('window', {
			setTimeout: (fn: () => void) => setTimeout(fn, 0),
			clearTimeout
		});
		queryClient.setQueryData(mediaQueryKeys.storage('ws-1'), {
			asset_count: 0,
			direct_upload_supported: true,
			internal_bytes: 0,
			limit_bytes: 0,
			upload_limits: { brand_font_bytes: 1, default_bytes: 1e9, video_bytes: 1e9 },
			used_bytes: 0
		} satisfies MediaStorage);
	});

	afterEach(() => {
		queryClient.clear();
		vi.unstubAllGlobals();
	});

	async function partTexts() {
		const byPart = new Map<string, string>();
		for (const request of FakeXHR.requests) {
			byPart.set(new URL(request.url).searchParams.get('partNumber')!, await request.body.text());
		}
		return [...byPart.entries()].sort().map(([, text]) => text);
	}

	it('uploads exact byte ranges without credentials, in signing batches, then completes', async () => {
		stubFetch(2);
		await upload();
		expect(await partTexts()).toEqual(['ABCD', 'EFGH', 'IJ']);
		for (const request of FakeXHR.requests) {
			expect(request.withCredentials).toBe(false);
			expect(request.headers).toEqual({ 'x-amz-meta': 'v' });
		}
		// 3 parts with at most 2 numbers per signing call.
		expect(signCalls.every((batch) => batch.length <= 2)).toBe(true);
		expect(signCalls.flat().sort()).toEqual([1, 2, 3]);
		expect(completeCalls).toBe(1);
		expect(abortCalls).toBe(0);
	});

	it('calls complete again while the server verifies the upload', async () => {
		stubFetch(100);
		const fetchStub = vi.mocked(fetch);
		const answer = fetchStub.getMockImplementation()!;
		const completeBodies: unknown[] = [];
		fetchStub.mockImplementation(async (input, init) => {
			if (String(input) === `${API}/complete`) {
				completeBodies.push(JSON.parse(String(init?.body)));
				if (completeBodies.length < 3) {
					return Response.json(
						{ id: 'm1', processing_status: 'verifying' },
						{ status: 202, headers: { 'Retry-After': '2' } }
					);
				}
			}
			return answer(input, init);
		});
		const result = await upload();
		expect(result.id).toBe('m1');
		expect(completeBodies).toEqual(Array(3).fill({ workspace_id: 'ws-1', accept_pending: true }));
	});

	it('stops calling complete when the signal aborts during verification', async () => {
		stubFetch(100);
		const fetchStub = vi.mocked(fetch);
		const answer = fetchStub.getMockImplementation()!;
		const controller = new AbortController();
		let pendingCalls = 0;
		fetchStub.mockImplementation(async (input, init) => {
			if (String(input) === `${API}/complete`) {
				pendingCalls++;
				controller.abort();
				return new Response(null, { status: 202 });
			}
			return answer(input, init);
		});
		await expect(upload({ signal: controller.signal })).rejects.toMatchObject({
			name: 'AbortError'
		});
		expect(pendingCalls).toBe(1);
	});

	it('reports aggregate progress ending at 1', async () => {
		stubFetch(100);
		const fractions: number[] = [];
		await uploadMediaFile({
			workspaceId: 'ws-1',
			file: new File([CONTENT], 'big.bin'),
			prepareVideo: false,
			onProgress: (p) => p.stage === 'uploading' && fractions.push(p.fraction)
		});
		expect(Math.max(...fractions)).toBe(1);
		expect(fractions.every((f) => f >= 0 && f <= 1)).toBe(true);
	});

	it('retries a transient 503 on one part', async () => {
		stubFetch(100);
		FakeXHR.handler = (request, attempt) =>
			request.url.includes('partNumber=2') && attempt === 1 ? 503 : 200;
		await upload();
		expect(FakeXHR.requests.filter((r) => r.url.includes('partNumber=2'))).toHaveLength(2);
		expect(completeCalls).toBe(1);
	});

	it('re-signs a part after 403 and retries it', async () => {
		stubFetch(100);
		FakeXHR.handler = (request) =>
			request.url.includes('partNumber=3') && request.url.includes('sig=1') ? 403 : 200;
		await upload();
		expect(signCalls).toEqual([[1, 2, 3], [3]]);
		expect(completeCalls).toBe(1);
	});

	it('aborts the session and stops uploading when the signal aborts', async () => {
		stubFetch(100);
		FakeXHR.handler = () => -1; // keep every PUT in flight
		const controller = new AbortController();
		const result = upload({ signal: controller.signal });
		await vi.waitFor(() => expect(FakeXHR.instances.length).toBe(3));
		controller.abort();
		await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		expect(FakeXHR.instances.every((xhr) => xhr.aborted)).toBe(true);
		expect(abortCalls).toBe(1);
		expect(completeCalls).toBe(0);
	});

	it('aborts the session on a fatal part failure', async () => {
		stubFetch(100);
		FakeXHR.handler = (request) => (request.url.includes('partNumber=1') ? 400 : 200);
		await expect(upload()).rejects.toMatchObject({ status: 400 });
		expect(abortCalls).toBe(1);
		expect(completeCalls).toBe(0);
	});

	it('retries transient HTTP 500/503 responses on complete and sends Idempotency-Key on session creation', async () => {
		let completeAttempts = 0;
		let sessionKey: string | null = null;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url = String(input);
				if (url.endsWith('/media/upload-session')) {
					sessionKey = new Headers(init?.headers).get('Idempotency-Key');
					return Response.json({
						media_id: 'm1',
						deduped: false,
						complete_url: `${API}/complete`,
						upload: {
							method: 'PUT',
							mode: 'single',
							url: 'https://bucket.example/m1',
							headers: { 'Content-Type': 'video/mp4' },
							expires_at: '2026-09-05T00:00:00Z',
							object_key: 'm1.mp4'
						}
					});
				}
				if (url === `${API}/complete`) {
					completeAttempts++;
					if (completeAttempts === 1) {
						return new Response('temporary outage', { status: 503 });
					}
					if (completeAttempts === 2) {
						return new Response('internal error', { status: 500 });
					}
					return Response.json({
						id: 'm1',
						url: '/media/m1',
						mime_type: 'video/mp4'
					});
				}
				throw new Error(`unexpected fetch ${url}`);
			})
		);

		const result = await upload();
		expect(result.id).toBe('m1');
		expect(sessionKey).toBeTruthy();
		expect(completeAttempts).toBe(3);
	});

	it('aborts the single-PUT upload session when the storage PUT fails fatally', async () => {
		let singleAbortCalls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.endsWith('/media/upload-session')) {
					return Response.json({
						media_id: 'm1',
						deduped: false,
						complete_url: `${API}/complete`,
						upload: {
							method: 'PUT',
							mode: 'single',
							url: 'https://bucket.example/m1',
							headers: { 'Content-Type': 'video/mp4' },
							expires_at: '2026-09-05T00:00:00Z',
							object_key: 'm1.mp4'
						}
					});
				}
				if (url === `${API}/abort`) {
					singleAbortCalls++;
					return new Response(null, { status: 204 });
				}
				throw new Error(`unexpected fetch ${url}`);
			})
		);
		FakeXHR.handler = () => 400;

		await expect(upload()).rejects.toMatchObject({ status: 400 });
		expect(singleAbortCalls).toBe(1);
	});
});
