import {
	readScopeImage,
	type ScopeSample,
	type ScopeCanvasSource
} from '#lib/editor-color-grade/scopes.ts';
export * from '#lib/editor-color-grade/scopes.ts';
let sample = $state.raw<ScopeSample | null>(null);
let gpuReader = $state(false);
let bitmapRequest = 0;

export const scopeSamples = {
	get current() {
		return sample;
	},
	/**
	 * True while a WebGPU scope renders the samples. Producers then hand over
	 * a GPU-resident ImageBitmap instead of drawing into a 2D canvas, which
	 * would read the preview back on the main thread.
	 */
	get gpuReader(): boolean {
		return gpuReader;
	},
	setGpuReader(active: boolean): void {
		gpuReader = active;
	},
	publish(itemId: string, image: ImageData): void {
		sample = { itemId, image, source: null };
	},
	publishCanvas(itemId: string, source: ScopeCanvasSource, image: ImageData | null = null): void {
		sample = { itemId, image, source };
	},
	/** Downscale `source` asynchronously on the GPU and publish it; later requests win. */
	publishBitmap(itemId: string, source: ImageBitmapSource, width: number, height: number): void {
		const request = ++bitmapRequest;
		void createImageBitmap(source, {
			resizeWidth: width,
			resizeHeight: height,
			resizeQuality: 'low'
		}).then(
			(bitmap) => {
				if (request === bitmapRequest) sample = { itemId, image: null, source: bitmap };
			},
			() => {
				if (request === bitmapRequest && sample?.itemId === itemId) sample = null;
			}
		);
	},
	readImage(target: ScopeSample): ImageData | null {
		return readScopeImage(target);
	},
	clear(itemId: string): void {
		bitmapRequest++;
		if (sample?.itemId === itemId) sample = null;
	}
};
