/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters, anti-slop/require-safety-comment-for-type-assertion -- Huma owns relay response schemas; each editor executor validates operation fields before mutation. This transport also canonicalizes authored JSON. */
export type EditorAgentKind = 'video' | 'image';

export interface EditorAgentRequest {
	id: string;
	operation: string;
	arguments: Record<string, unknown>;
	status: string;
}

/** A request that names no revision edits whatever is open now. */
export function withCurrentRevision(
	request: EditorAgentRequest,
	revision: string
): EditorAgentRequest {
	return { ...request, arguments: { expected_revision: revision, ...request.arguments } };
}

interface EditorAgentRegistration {
	session: { id: string };
	epoch: string;
}

/** What the editor reports about its project with registrations and responses. */
export interface EditorAgentState {
	projectName: string;
	revision?: string;
}

export interface EditorAgentConnection {
	workspaceID: string;
	projectID: string;
	kind: EditorAgentKind;
	storage?: 'local' | 'cloud';
	handle: (request: EditorAgentRequest) => Promise<Record<string, unknown>>;
	/** Current project name and authored revision, listed by `editor_sessions`. */
	state?: () => Promise<EditorAgentState>;
	onStatus?: (status: 'connected' | 'disconnected' | 'working') => void;
	onSession?: (sessionID: string | null) => void;
}

/**
 * A result may carry a function under this key to run once its response is
 * delivered, such as opening another project in this tab (`project_open`).
 */
export const AFTER_RESPONSE = Symbol('editor-agent-after-response');

const relayPath = '/api/v1/editor-agent/sessions';
const activeRequestHeartbeatMs = 10_000;
/** The server holds an idle poll this long and answers as soon as a request is queued. */
const longPollMs = 25_000;
/**
 * Read-only wait operations that may run alongside the main request loop so
 * follow-up calls like `export_cancel` are leased and answered immediately.
 */
const concurrentWaitOperations = new Set(['export_status', 'review_inspect']);
/**
 * Identifies this page load. When the tab opens another project it registers
 * with the same id, so it keeps its relay session and the agent's queued requests.
 */
const tabID = crypto.randomUUID();

async function relayJSON<T>(url: string, options: RequestInit = {}): Promise<T> {
	const response = await fetch(url, { ...options, credentials: 'include' });
	if (!response.ok) throw new Error(`Editor connection failed (${response.status})`);
	return (await response.json()) as T;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal.aborted) return resolve();
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal.removeEventListener('abort', done);
			resolve();
		}
		signal.addEventListener('abort', done, { once: true });
	});
}

interface EditorAgentStateBody {
	project_name: string;
	revision?: string;
}

function stateBody(state: EditorAgentState): EditorAgentStateBody {
	const body: EditorAgentStateBody = { project_name: state.projectName.slice(0, 200) };
	if (state.revision) body.revision = state.revision;
	return body;
}

/** The editor owns the operation. The server only routes requests and keeps receipts. */
export function connectEditorAgent(connection: EditorAgentConnection): () => void {
	const controller = new AbortController();
	let current: EditorAgentRegistration | null = null;
	let handedOff = false;
	let activeRequests = 0;
	const processed = new Map<
		string,
		{ result: Record<string, unknown>; error: Record<string, unknown> }
	>();

	async function currentState(): Promise<EditorAgentState | undefined> {
		try {
			return await connection.state?.();
		} catch {
			return undefined;
		}
	}

	async function register(): Promise<EditorAgentRegistration> {
		const state = await currentState();
		controller.signal.throwIfAborted();
		return relayJSON<EditorAgentRegistration>(relayPath, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				workspace_id: connection.workspaceID,
				project_id: connection.projectID,
				editor_kind: connection.kind,
				tab_id: tabID,
				storage: connection.storage,
				...(state && stateBody(state))
			}),
			signal: controller.signal
		});
	}

	function connected(registration: EditorAgentRegistration) {
		return !controller.signal.aborted && current === registration;
	}

	async function processRequest(
		registration: EditorAgentRegistration,
		request: EditorAgentRequest
	): Promise<void> {
		const base = `${relayPath}/${encodeURIComponent(registration.session.id)}`;
		const epoch = encodeURIComponent(registration.epoch);
		activeRequests += 1;
		connection.onStatus?.('working');
		let afterResponse: (() => void) | undefined;
		try {
			let reply = processed.get(request.id);
			if (!reply) {
				const heartbeat = setInterval(() => {
					void relayJSON<EditorAgentRequest>(
						`${base}/requests/${encodeURIComponent(request.id)}?epoch=${epoch}`,
						{ signal: controller.signal }
					).catch(() => {});
				}, activeRequestHeartbeatMs);
				const stopHeartbeat = () => clearInterval(heartbeat);
				controller.signal.addEventListener('abort', stopHeartbeat, { once: true });
				try {
					const result = await connection.handle(request);
					const after = (result as { [AFTER_RESPONSE]?: () => void })[AFTER_RESPONSE];
					if (typeof after === 'function') afterResponse = after;
					reply = { result, error: {} };
				} catch (error) {
					reply = {
						result: {},
						error: {
							code: error instanceof EditorAgentOperationError ? error.code : 'operation_failed',
							message: error instanceof Error ? error.message : 'Editor operation failed'
						}
					};
				} finally {
					stopHeartbeat();
					controller.signal.removeEventListener('abort', stopHeartbeat);
				}
				if (!connected(registration)) return;
				processed.set(request.id, reply);
			}
			const state = await currentState();
			if (!connected(registration)) return;
			await relayJSON(`${base}/requests/${encodeURIComponent(request.id)}/response`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					epoch: registration.epoch,
					...reply,
					state: state && stateBody(state)
				}),
				signal: controller.signal
			});
			if (!connected(registration)) return;
			processed.delete(request.id);
		} finally {
			activeRequests = Math.max(0, activeRequests - 1);
			if (activeRequests === 0 && connected(registration)) {
				connection.onStatus?.('connected');
			}
		}
		if (afterResponse) {
			// Stop polling before the tab moves on, so no long poll is cut off
			// mid-flight and the session survives until the next project registers.
			handedOff = true;
			afterResponse();
		}
	}

	async function poll(registration: EditorAgentRegistration): Promise<void> {
		const base = `${relayPath}/${encodeURIComponent(registration.session.id)}`;
		const epoch = encodeURIComponent(registration.epoch);
		// Long poll: the lease arrives as soon as an agent queues a request, and
		// a hidden tab's timer throttling cannot delay it.
		const payload = await relayJSON<{ request: EditorAgentRequest | null }>(
			`${base}/next?epoch=${epoch}&wait_ms=${longPollMs}`,
			{ signal: controller.signal }
		);
		const request = payload.request;
		if (!request || controller.signal.aborted || handedOff) return;
		if (concurrentWaitOperations.has(request.operation)) {
			// Keep polling so export_cancel and other calls are not blocked behind a status wait.
			void processRequest(registration, request).catch(() => {});
			return;
		}
		await processRequest(registration, request);
	}

	function closeSession(registration: EditorAgentRegistration): void {
		void fetch(
			`${relayPath}/${encodeURIComponent(registration.session.id)}?epoch=${encodeURIComponent(registration.epoch)}`,
			{ method: 'DELETE', credentials: 'include', keepalive: true }
		).catch(() => {});
	}

	void (async () => {
		while (!controller.signal.aborted && !handedOff) {
			try {
				current = await register();
				if (controller.signal.aborted) {
					closeSession(current);
					break;
				}
				connection.onSession?.(current.session.id);
				connection.onStatus?.('connected');
				while (!controller.signal.aborted && !handedOff) await poll(current);
			} catch {
				if (controller.signal.aborted) break;
				connection.onStatus?.('disconnected');
				if (current) closeSession(current);
				current = null;
				await pause(1500, controller.signal);
			} finally {
				current = null;
				processed.clear();
				if (!controller.signal.aborted) connection.onSession?.(null);
			}
		}
	})();

	return () => {
		if (controller.signal.aborted) return;
		const registration = current;
		controller.abort();
		connection.onSession?.(null);
		connection.onStatus?.('disconnected');
		// A tab that handed off to its next project keeps the session open for it.
		if (registration && !handedOff) closeSession(registration);
	};
}

export class EditorAgentOperationError extends Error {
	constructor(
		readonly code: string,
		message: string
	) {
		super(message);
	}
}

/** `detail: "full"` asks for every field instead of the short lines a reply has by default. */
export function wantsEverything(detail: unknown): boolean {
	if (detail !== undefined && detail !== 'lines' && detail !== 'full')
		throw new EditorAgentOperationError('invalid_operation', 'detail must be "lines" or "full"');
	return detail === 'full';
}

export function editorCanonicalJSON(value: unknown): string {
	return JSON.stringify(value, (_key, entry) =>
		entry && typeof entry === 'object' && !Array.isArray(entry)
			? Object.fromEntries(
					Object.entries(entry).sort(([left], [right]) =>
						left < right ? -1 : left > right ? 1 : 0
					)
				)
			: entry
	);
}

export async function editorAuthoredRevision(document: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(editorCanonicalJSON(document));
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (part) => part.toString(16).padStart(2, '0')).join('');
}
