import { describe, expect, it } from 'vitest';
import { readAssistantStream } from './assistant-stream';

function streamOf(...chunks: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
			controller.close();
		}
	});
}

describe('readAssistantStream', () => {
	it('reports steps as they arrive, ignores heartbeats and returns done across split chunks', async () => {
		const seen: string[] = [];
		const done = await readAssistantStream(
			streamOf(
				'{"type":"started"}\n{"type":"heartbeat"}\n{"type":"step","step":{"operation":"editor_context","res',
				'ult":{}}}\n{"type":"done","reply":"Done.","steps":[{"operation":"editor_context","result":{}}]}'
			),
			{ onStep: (step, count) => seen.push(`${count}:${step.operation}`) }
		);
		expect(seen).toEqual(['1:editor_context']);
		expect(done.reply).toBe('Done.');
		expect(done.steps).toHaveLength(1);
	});

	it('throws the detail of an error event', async () => {
		await expect(
			readAssistantStream(
				streamOf(
					'{"type":"started"}\n{"type":"error","status":502,"detail":"Hosted editor assistant failed"}\n'
				),
				{ onStep: () => {} }
			)
		).rejects.toThrow('Hosted editor assistant failed');
	});

	it('throws when the stream ends without a terminal event', async () => {
		await expect(
			readAssistantStream(streamOf('{"type":"started"}\n'), {
				onStep: () => {}
			})
		).rejects.toThrow();
	});
});
