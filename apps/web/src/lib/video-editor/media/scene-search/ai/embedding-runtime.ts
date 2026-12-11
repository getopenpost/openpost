// Ported from FreeCut (MIT).
import { createLogger } from '@openpost/editor-shared/workspace';
import { localAiRuntimeRegistry } from '../../../local-ai/runtime-registry';
import type { ClipWorkerOutboundMessage } from './clip-worker';
import type { EmbeddingsOptions } from './embedding-types';
import type { EmbeddingsOutboundMessage } from './embeddings-worker';
import { addAbortableWorkerMessageListener } from './worker-message-listener';

type Reply = ClipWorkerOutboundMessage | EmbeddingsOutboundMessage;

interface EmbeddingModel {
	id: string;
	label: string;
	createWorker: () => Worker;
	logger: string;
	workerName: string;
	initTimeoutMs: number;
	initAborted: string;
	embedName: string;
	resultType: 'vectors' | 'embeddings';
}

interface Session {
	worker: Worker;
	unload: AbortController;
	ready?: Promise<void>;
}

export function createEmbeddingRuntime<Request extends object>(model: EmbeddingModel) {
	const log = createLogger(model.logger);
	let session: Session | undefined;
	let nextId = 0;

	function dispose() {
		if (!session) return;
		const { worker, unload } = session;
		session = undefined;
		unload.abort(new DOMException(`${model.label} runtime was unloaded.`, 'AbortError'));
		try {
			worker.postMessage({ type: 'dispose' });
		} finally {
			worker.terminate();
		}
	}

	function getSession(): Session {
		if (!session) {
			const worker = model.createWorker();
			worker.addEventListener('error', (event) => {
				log.error(`${model.workerName} worker errored`, event.message);
			});
			session = { worker, unload: new AbortController() };
		}
		return session;
	}

	async function exchange<T>(
		{ worker, unload }: Session,
		options: EmbeddingsOptions,
		request: { type: 'init' } | (Request & { id: number }),
		onReply: (reply: Reply, resolve: (value: T) => void, reject: (error: Error) => void) => void
	): Promise<T> {
		const signal = options.signal
			? AbortSignal.any([unload.signal, options.signal])
			: unload.signal;
		const { promise, resolve, reject } = Promise.withResolvers<T>();
		const init = !('id' in request);
		const detach = addAbortableWorkerMessageListener({
			worker,
			signal,
			onAbort: () =>
				reject(signal.reason ?? new Error(init ? model.initAborted : `${model.embedName} aborted`)),
			onMessage: (event: MessageEvent<Reply>) => {
				if (!signal.aborted) onReply(event.data, resolve, reject);
			}
		});
		if (!detach) return promise;
		const timeout = init
			? setTimeout(
					() => reject(new Error(`${model.workerName} worker init timed out`)),
					model.initTimeoutMs
				)
			: undefined;
		try {
			worker.postMessage(request);
			return await promise;
		} finally {
			clearTimeout(timeout);
			detach();
		}
	}

	function ensureReady(options: EmbeddingsOptions = {}): Promise<void> {
		const current = getSession();
		if (current.ready) return current.ready;
		current.ready = exchange<void>(
			current,
			options,
			{ type: 'init' },
			(message, resolve, reject) => {
				if (message.type === 'ready') resolve();
				else if (message.type === 'progress') {
					options.onProgress?.({ stage: 'loading-model', percent: message.percent ?? 0 });
				} else if (message.type === 'error' && message.id === undefined) {
					reject(new Error(message.message ?? `${model.workerName} worker init failed`));
				}
			}
		);
		current.ready.catch(() => {
			current.ready = undefined;
		});
		return current.ready;
	}

	async function embed(request: Request, options: EmbeddingsOptions = {}): Promise<Float32Array[]> {
		const current = getSession();
		await ensureReady(options);
		const id = ++nextId;
		return exchange<Float32Array[]>(
			current,
			options,
			{ ...request, id },
			(message, resolve, reject) => {
				if (!('id' in message) || message.id !== id) return;
				if (message.type === model.resultType) resolve(message.vectors);
				else if (message.type === 'error')
					reject(new Error(message.message ?? `${model.embedName} failed`));
			}
		);
	}

	const isLoaded = () => session !== undefined;
	localAiRuntimeRegistry.register({ id: model.id, label: model.label, isLoaded, unload: dispose });
	return { ensureReady, embed, isLoaded, dispose };
}
