import { client } from '#lib/api/client.ts';
import type { components, operations } from '#lib/api/types.js';
import { apiProblem } from '#lib/errors.ts';

export type WebsiteEvent =
	operations['read-website']['responses'][200]['content']['application/x-ndjson'];
export type WebsitePage = components['schemas']['WebsitePage'];
export type WebsiteLogo = components['schemas']['WebsiteLogo'];
export type WebsiteColor = components['schemas']['WebsiteColor'];
export type WebsiteVoice = components['schemas']['WebsiteVoice'];
export type WebsitePost = components['schemas']['WebsitePost'];
export type WebsiteFailure = NonNullable<WebsiteEvent['code']>;

/** Reads findings as the server makes them. Throws when the stream ends without its last event. */
export async function readWebsite(
	workspaceId: string,
	url: string,
	onEvent: (event: WebsiteEvent) => void,
	signal: AbortSignal
): Promise<void> {
	const { data, error, response } = await client.POST('/website-start/read', {
		parseAs: 'stream',
		body: { workspace_id: workspaceId, url },
		signal
	});
	if (error || !data) throw apiProblem({ error, response });
	const reader = data.pipeThrough(new TextDecoderStream()).getReader();
	let buffer = '';
	let ended = false;
	const handle = (line: string) => {
		if (!line.trim()) return;
		// SAFETY: every line comes from OpenPost's own endpoint, which writes one event per line.
		const event = JSON.parse(line) as WebsiteEvent;
		ended ||= event.type === 'done' || event.type === 'error';
		onEvent(event);
	};
	try {
		while (!ended) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += value;
			const lines = buffer.split('\n');
			buffer = lines.pop() ?? '';
			for (const line of lines) {
				handle(line);
				if (ended) break;
			}
		}
		if (!ended) handle(buffer);
	} finally {
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
	if (!ended) throw new Error('The website reading ended early.');
}
