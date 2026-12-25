import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorController } from './editor.svelte';
import type { OpenPostFabricAdapter } from './fabric-adapter';
import type { FullResolutionPage } from './full-resolution';
import { ImageEditorMagicScan, MAXIMUM_MAGIC_SCAN_PIXELS } from './magic-scan';
import type { SelectionPoint } from './selection';

interface MagicSelectionEnvironment {
	editor: ImageEditorController;
	adapter: () => OpenPostFabricAdapter | null;
	announce: (message: string) => void;
}

interface MagicSelectionScan {
	tolerance: number;
	contiguous: boolean;
	/** The pixels to look through, and where the pointer is in them. */
	read(page: FullResolutionPage): { image: ImageData; point: SelectionPoint } | null;
	onComplete(mask: Uint8Array, image: ImageData): void;
	/** Whether to outline what was found before it is applied. */
	outline?: boolean;
}

interface PixelMask {
	width: number;
	height: number;
	data: Uint8Array;
}

/** One scan at a time for pixels like the one under the pointer. */
export class ImageEditorMagicSelection {
	busy = $state(false);
	progress = $state(0);
	error = $state('');
	/** A finished scan of the whole page, outlined while its result is applied. */
	found = $state.raw<PixelMask | null>(null);
	private readonly scanner = new ImageEditorMagicScan();
	private abort: AbortController | null = null;

	constructor(private readonly environment: MagicSelectionEnvironment) {}

	async scan(options: MagicSelectionScan): Promise<void> {
		const { editor, adapter, announce } = this.environment;
		const { tolerance, contiguous, read, onComplete, outline = true } = options;
		this.abort?.abort();
		const controller = new AbortController();
		const { signal } = controller;
		this.abort = controller;
		this.busy = true;
		this.progress = 0;
		this.error = '';
		this.found = null;
		const pageID = editor.activePageID;
		try {
			const sampled = await adapter()?.readPixels(read);
			if (signal.aborted || !sampled || editor.activePageID !== pageID) return;
			const { image, point } = sampled;
			const { width, height, data } = image;
			const mask = await this.scanner.scan(
				{ width, height, data, point, tolerance, contiguous },
				{
					signal,
					onProgress: (fraction) => {
						if (!signal.aborted) this.progress = fraction;
					}
				}
			);
			if (signal.aborted) return;
			const page = editor.activePageDimensions;
			if (outline && width === page.width && height === page.height) {
				this.found = { width, height, data: mask };
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
				if (signal.aborted) return;
			}
			onComplete(mask, image);
		} catch (cause) {
			if (signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError')) return;
			this.error =
				cause instanceof RangeError
					? m.image_editor_magic_scan_too_large({ limit: MAXIMUM_MAGIC_SCAN_PIXELS })
					: toUserMessage(cause, m.image_editor_magic_scan_failed());
			announce(this.error);
		} finally {
			if (this.abort === controller) this.finish();
		}
	}

	cancel(): void {
		this.abort?.abort();
		this.scanner.cancel();
		this.finish();
		this.environment.announce(m.image_editor_magic_scan_cancelled());
	}

	dispose(): void {
		this.abort?.abort();
		this.scanner.dispose();
	}

	private finish(): void {
		this.abort = null;
		this.busy = false;
		this.progress = 0;
		this.found = null;
	}
}
