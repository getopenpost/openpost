const encoder = new TextEncoder();

interface SerializeRequest {
	id: number;
	data: unknown;
}

self.onmessage = (event: MessageEvent<SerializeRequest>) => {
	const { id, data } = event.data;
	try {
		const bytes = encoder.encode(JSON.stringify(data, null, '\t'));
		const buffer = bytes.buffer;
		self.postMessage({ id, buffer }, [buffer]);
	} catch (error) {
		self.postMessage({
			id,
			error: error instanceof Error ? error.message : String(error)
		});
	}
};
