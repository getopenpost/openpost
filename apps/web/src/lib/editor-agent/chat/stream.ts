/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- Lines come from OpenPost's own assistant endpoint, whose Huma schema owns them. */
import type { ChatCall, ChatProblem, WireMessage } from './types';

export class ChatError extends Error {
	constructor(
		readonly problem: ChatProblem,
		readonly allowance?: string
	) {
		super(problem);
	}
}

export interface ServerResult {
	call_id: string;
	operation: string;
	result: string;
	failed: boolean;
}

export interface ChatAnswer {
	message: WireMessage;
	/** Operations for the open editor. */
	calls: ChatCall[];
	/** Calls the server answered itself. */
	results: ServerResult[];
}

interface ChatEvent {
	status?: number;
	code?: string;
	detail?: string;
	type?: string;
	text?: string;
	message?: WireMessage;
	calls?: ChatCall[];
	call_id?: string;
	operation?: string;
	result?: string;
	failed?: boolean;
}

/** Reads one model answer. `onText` gets the words as they arrive. */
export async function readChatAnswer(
	stream: ReadableStream<Uint8Array>,
	onText: (text: string) => void
): Promise<ChatAnswer> {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	const answer: ChatAnswer = {
		message: { role: 'assistant', content: '' },
		calls: [],
		results: []
	};
	let buffer = '';
	let done = false;

	function read(line: string): void {
		if (!line.trim()) return;
		const event = JSON.parse(line) as ChatEvent;
		switch (event.type) {
			case 'text':
				onText(event.text ?? '');
				break;
			case 'message':
				if (event.message) answer.message = event.message;
				answer.calls = event.calls ?? [];
				break;
			case 'result':
				answer.results.push({
					call_id: event.call_id ?? '',
					operation: event.operation ?? '',
					result: event.result ?? '',
					failed: event.failed === true
				});
				break;
			case 'done':
				done = true;
				break;
			case 'error': {
				// The rest of the allowance comes free again within minutes.
				const busy = event.code === 'ai_allowance_busy';
				if (
					(busy ||
						event.code === 'ai_allowance_used' ||
						event.code === 'provider_access_refused') &&
					typeof event.detail === 'string'
				)
					throw new ChatError(busy ? 'failed' : 'unavailable', event.detail);
				throw new ChatError('failed');
			}
		}
	}

	try {
		for (;;) {
			const { value, done: finished } = await reader.read();
			buffer += decoder.decode(value, { stream: !finished });
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				read(line);
				if (done) return answer;
			}
			if (finished) break;
		}
		read(buffer);
	} finally {
		reader.cancel().catch(() => {});
		reader.releaseLock();
	}
	if (!done) throw new ChatError('offline');
	return answer;
}
