import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectEditorAgent, type EditorAgentRequest } from './browser-relay';
import { cancelEditorExport, startEditorExport, waitForEditorExportStatus } from './export-jobs';

interface RecordedResponse {
	requestId: string;
	atMs: number;
	status: string;
}

interface PollWaiter {
	wake: (() => void) | null;
}

type RelayMockPayload =
	| { session: { id: string }; epoch: string }
	| { request: EditorAgentRequest | null }
	| { ok: true };

function jsonResponse(body: RelayMockPayload): Response {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});
}

describe('browser-relay concurrent export_status wait', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('discards a leased request delivered after disconnect', async () => {
		const poll = Promise.withResolvers<Response>();
		const polling = Promise.withResolvers<void>();
		vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
			if (url.includes('/next?')) {
				polling.resolve();
				return poll.promise;
			}
			return init?.method === 'POST'
				? jsonResponse({ session: { id: 'sess-1' }, epoch: 'epoch-1' })
				: jsonResponse({ ok: true });
		});
		const handle = vi.fn(async () => ({}));
		const onSession = vi.fn();
		const disconnect = connectEditorAgent({
			workspaceID: 'ws-1',
			projectID: 'proj-1',
			kind: 'video',
			handle,
			onSession
		});
		await polling.promise;
		disconnect();
		onSession.mockClear();
		poll.resolve(
			jsonResponse({
				request: {
					id: 'old',
					operation: 'video_edit',
					arguments: {},
					status: 'leased'
				}
			})
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(handle).not.toHaveBeenCalled();
		expect(onSession).not.toHaveBeenCalled();
	});

	it('answers export_cancel promptly while export_status is waiting and wakes the status call', async () => {
		const exportJob = startEditorExport('proj-1', 'rev-1', (signal) => {
			return new Promise((_resolve, reject) => {
				signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
			});
		});

		const queue: EditorAgentRequest[] = [
			{
				id: 'req-status',
				operation: 'export_status',
				arguments: { project_id: 'proj-1', export_id: exportJob.export_id, wait_ms: 2_000 },
				status: 'leased'
			}
		];
		const waiter: PollWaiter = { wake: null };
		const responses = new Map<string, RecordedResponse>();
		let resolveAll!: () => void;
		const allAnswered = new Promise<void>((resolve) => {
			resolveAll = resolve;
		});
		const startedAt = performance.now();

		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
				const url = input instanceof Request ? input.url : String(input);
				if (url === '/api/v1/editor-agent/sessions' && init?.method === 'POST') {
					return jsonResponse({ session: { id: 'sess-1' }, epoch: 'epoch-1' });
				}
				if (url.includes('/next?')) {
					if (queue.length === 0) {
						await new Promise<void>((resolve) => {
							waiter.wake = resolve;
							init?.signal?.addEventListener('abort', () => resolve(), { once: true });
						});
						waiter.wake = null;
					}
					if (init?.signal?.aborted) {
						throw new DOMException('Aborted', 'AbortError');
					}
					return jsonResponse({ request: queue.shift() ?? null });
				}
				const responseMatch = /\/requests\/([^/]+)\/response$/.exec(url);
				if (responseMatch && init?.method === 'POST') {
					const requestId = responseMatch[1]!;
					// SAFETY: Mock fetch inspects the JSON payload posted by browser-relay.ts in this test.
					const parsed = JSON.parse(String(init.body)) as { result?: { status?: string } };
					responses.set(requestId, {
						requestId,
						atMs: performance.now() - startedAt,
						status: parsed.result?.status ?? ''
					});
					if (responses.has('req-status') && responses.has('req-cancel')) {
						resolveAll();
					}
					return jsonResponse({ ok: true });
				}
				return jsonResponse({ ok: true });
			})
		);

		let statusStartedResolve!: () => void;
		const statusStarted = new Promise<void>((resolve) => {
			statusStartedResolve = resolve;
		});

		const disconnect = connectEditorAgent({
			workspaceID: 'ws-1',
			projectID: 'proj-1',
			kind: 'video',
			handle: async (request) => {
				if (request.operation === 'export_status') {
					statusStartedResolve();
					const job = await waitForEditorExportStatus('proj-1', exportJob.export_id, 2_000);
					return { status: job?.status ?? 'missing' };
				}
				if (request.operation === 'export_cancel') {
					const job = cancelEditorExport('proj-1', exportJob.export_id);
					return { status: job?.status ?? 'missing' };
				}
				return {};
			}
		});

		try {
			await statusStarted;
			const cancelSentAt = performance.now() - startedAt;
			queue.push({
				id: 'req-cancel',
				operation: 'export_cancel',
				arguments: { project_id: 'proj-1', export_id: exportJob.export_id },
				status: 'leased'
			});
			waiter.wake?.();

			await allAnswered;
			const cancelReply = responses.get('req-cancel')!;
			const statusReply = responses.get('req-status')!;
			expect(cancelReply.status).toBe('cancelling');
			expect(statusReply.status).toBe('cancelled');
			// Both cancel and the waiting status call must settle promptly, well under the 2s wait slice.
			expect(cancelReply.atMs - cancelSentAt).toBeLessThan(400);
			expect(statusReply.atMs - cancelSentAt).toBeLessThan(400);
		} finally {
			disconnect();
		}
	});
});
