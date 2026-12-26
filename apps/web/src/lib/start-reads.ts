// app.html starts the reads a signed-in start needs beside the downloads instead of after them.
// Each one answers the app's own request for the same address, once.
const USABLE_FOR_MS = 30_000;

export function takeStartRead(request: Request): Promise<Response> | undefined {
	const reads = typeof window === 'undefined' ? undefined : window.openPostStartReads;
	if (!reads) return undefined;
	// A change, a new sign-in or a long wait makes the remaining answers old.
	if (request.method !== 'GET' || performance.now() > USABLE_FOR_MS) {
		window.openPostStartReads = undefined;
		return undefined;
	}
	const { pathname, search } = new URL(request.url);
	const address = pathname + search;
	const response = reads[address];
	delete reads[address];
	return response;
}

/** The page is opening for the first time and some of its answers are still on their way in. */
export function hasStartReads(): boolean {
	return Object.keys(window.openPostStartReads ?? {}).length > 0;
}
