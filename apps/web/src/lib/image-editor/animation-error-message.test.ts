import { describe, expect, it, vi } from 'vitest';
import { UploadRequestError } from '#lib/media-upload-client.ts';
import { imageEditorErrorMessage } from './animation-error-message';

describe('imageEditorErrorMessage', () => {
	it('never shows raw server text for a failed request', () => {
		vi.spyOn(console, 'error').mockImplementation(() => undefined);
		const cause = new UploadRequestError('storage unavailable', 500);

		const message = imageEditorErrorMessage(cause, 'Export failed.');

		expect(message).toMatch(/^Export failed\. /u);
		expect(message).not.toContain('storage unavailable');
		expect(imageEditorErrorMessage(cause)).toBeUndefined();
	});

	it('keeps translated local errors', () => {
		expect(imageEditorErrorMessage(new Error('This file is too large.'))).toBe(
			'This file is too large.'
		);
	});
});
