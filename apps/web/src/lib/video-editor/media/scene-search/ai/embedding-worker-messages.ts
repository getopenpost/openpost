// Ported from FreeCut (MIT).
type EmbeddingHandlers = {
	init: () => Promise<void>;
	dispose: () => void;
	embedText: (id: number, texts: string[]) => Promise<void>;
} & (
	| { textCommand: 'embed' }
	| { textCommand: 'embed-text'; embedImages: (id: number, blobs: Blob[]) => Promise<void> }
);

interface RawMessage {
	type?: unknown;
	id?: unknown;
	texts?: unknown;
	blobs?: unknown;
}

function isMessage(value: unknown): value is RawMessage {
	return typeof value === 'object' && value !== null;
}

function isString(value: unknown): value is string {
	return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
	return typeof value === 'number';
}

function isBlob(value: unknown): value is Blob {
	return value instanceof Blob;
}

export function listenForEmbeddingMessages(handlers: EmbeddingHandlers): void {
	self.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
		if (!isMessage(data)) return;
		const id = isNumber(data.id) ? data.id : 0;
		switch (data.type) {
			case 'init':
				void handlers.init();
				break;
			case 'dispose':
				handlers.dispose();
				break;
			case handlers.textCommand:
				void handlers.embedText(id, Array.isArray(data.texts) ? data.texts.filter(isString) : []);
				break;
			case 'embed-images':
				if ('embedImages' in handlers) {
					void handlers.embedImages(id, Array.isArray(data.blobs) ? data.blobs.filter(isBlob) : []);
				}
				break;
		}
	});
}

export function createProgressReporter(
	post: (message: { type: 'progress'; percent: number }) => void
) {
	let lastPct = 0;
	return (info: { status?: string; total?: number; loaded?: number }) => {
		if (info.status !== 'progress' || !info.total || !info.loaded) return;
		const pct = (info.loaded / info.total) * 100;
		if (pct - lastPct > 2) {
			lastPct = pct;
			post({ type: 'progress', percent: Math.round(pct) });
		}
	};
}
