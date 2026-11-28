/**
 * Cancellation primitives shared by every editor worker, service and panel.
 *
 * Cancelled work is not a failure: callers check `isAbortError` and return
 * quietly instead of reporting it. Throw `abortError()` (never a plain Error)
 * when a signal fires so every layer recognises the cancellation.
 */

/** A DOMException named AbortError. The message is for logs only. */
export function abortError(message = 'Operation cancelled'): DOMException {
	return new DOMException(message, 'AbortError');
}

/**
 * True for any cancellation: a DOMException or Error named AbortError (fetch,
 * AbortSignal, Web Locks) and the media importer's MediaImportCancelledError.
 */
export function isAbortError(error: unknown): boolean {
	if (!(error instanceof Error) && !(error instanceof DOMException)) return false;
	return error.name === 'AbortError' || error.name === 'MediaImportCancelledError';
}

/** Throws the signal's own reason when it is an abort error, otherwise `abortError(message)`. */
export function throwIfAborted(signal: AbortSignal | undefined, message?: string): void {
	if (!signal?.aborted) return;
	throw isAbortError(signal.reason) ? signal.reason : abortError(message);
}
