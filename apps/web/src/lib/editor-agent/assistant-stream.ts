export interface AssistantStep {
	operation: string;
	result: unknown;
}

export interface AssistantDone {
	reply: string;
	steps: AssistantStep[];
	pending_request_id?: string;
}

export interface AssistantStreamHandlers {
	onStep: (step: AssistantStep, count: number) => void;
}

interface AssistantEvent {
	type?: string;
	step?: AssistantStep;
	reply?: string;
	steps?: AssistantStep[];
	pending_request_id?: string;
	detail?: string;
}

/**
 * Reads the assistant NDJSON stream. Heartbeats and unknown events are ignored.
 * Resolves with the terminal done event and throws on an error event or a
 * stream that ends without a terminal event.
 */
export async function readAssistantStream(
	stream: ReadableStream<Uint8Array>,
	handlers: AssistantStreamHandlers
): Promise<AssistantDone> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let stepCount = 0;
	let done: AssistantDone | null = null;

	function handle(line: string): void {
		if (!line.trim()) return;
		// SAFETY: lines come from OpenPost's own assistant endpoint, which emits one JSON event per line.
		const event = JSON.parse(line) as AssistantEvent;
		if (event.type === 'step' && event.step) {
			stepCount++;
			handlers.onStep(event.step, stepCount);
		} else if (event.type === 'done') {
			done = {
				reply: event.reply ?? '',
				steps: event.steps ?? [],
				pending_request_id: event.pending_request_id
			};
		} else if (event.type === 'error') {
			throw new Error(event.detail || 'Assistant unavailable.');
		}
	}

	try {
		for (;;) {
			const { value, done: finished } = await reader.read();
			if (finished) break;
			buffer += decoder.decode(value, { stream: true });
			let newline = buffer.indexOf('\n');
			while (newline >= 0) {
				handle(buffer.slice(0, newline));
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf('\n');
			}
		}
		buffer += decoder.decode();
		handle(buffer);
	} finally {
		reader.releaseLock();
	}
	if (!done) throw new Error('Assistant unavailable.');
	return done;
}
