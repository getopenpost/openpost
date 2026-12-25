import { afterEach, expect, it, vi } from 'vitest';
import { mediaImportFailureMessage } from './import-failure';

afterEach(() => vi.restoreAllMocks());

it.each([
	['Input has an unsupported or unrecognizable format.', 0],
	['The file does not contain a usable video or audio track.', 0],
	['This file is not a valid Lottie animation.', 0],
	['The source image could not be decoded.', 0],
	['The project folder is full.', 1]
])('reports only what is not the fault of the file: %s', (message, reports) => {
	// Anything written with console.error becomes an error report.
	const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	expect(mediaImportFailureMessage(new Error(message))).not.toContain(message);
	expect(reported).toHaveBeenCalledTimes(reports);
});
