import { expect, it, vi } from 'vitest';
import { encodeImageCanvas } from './image-encode.ts';

it('falls back and retires the idle worker after a failed bitmap transfer', async () => {
	vi.useFakeTimers();
	const terminate = vi.fn();
	const close = vi.fn();
	vi.stubGlobal('OffscreenCanvas', class {});
	vi.stubGlobal('createImageBitmap', async () => ({ close }));
	vi.stubGlobal(
		'Worker',
		class {
			terminate = terminate;
			postMessage() {
				throw new DOMException('Transfer failed', 'DataCloneError');
			}
		}
	);
	const png = new Blob(['fallback'], { type: 'image/png' });
	// SAFETY: PNG fallback uses only the source canvas's toBlob method.
	const canvas = { toBlob: (callback: BlobCallback) => callback(png) } as HTMLCanvasElement;
	try {
		await expect(encodeImageCanvas(canvas, 'image/png', 1)).resolves.toBe(png);
		expect(close).toHaveBeenCalledOnce();
		await vi.runAllTimersAsync();
		expect(terminate).toHaveBeenCalledOnce();
	} finally {
		vi.useRealTimers();
	}
});
