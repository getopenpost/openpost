import {
	SCOPE_CAPTURE_INTERVAL_PAUSED_MS,
	SCOPE_SAMPLE_SIZE_PAUSED
} from '#lib/editor-color-grade/scopes.ts';
import { captureScopeSample } from '#lib/video-editor/effects/scope-sample-capture.ts';
import type { ImageEditorController } from './editor.svelte';

/** Hands the color scopes a small copy of the page, as often as they can use one. */
export class ImageEditorCanvasScopes {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private lastCapture = 0;
	private pending: { source: HTMLCanvasElement; pageID: string } | null = null;

	constructor(private readonly editor: ImageEditorController) {}

	schedule(source: HTMLCanvasElement, pageID: string): void {
		if (!this.editor.colorScopesActive) return;
		this.pending = { source, pageID };
		if (this.timer !== null) return;
		const wait = this.lastCapture + SCOPE_CAPTURE_INTERVAL_PAUSED_MS - performance.now();
		if (wait <= 0) this.publish();
		else this.timer = setTimeout(() => this.publish(), wait);
	}

	dispose(): void {
		if (this.timer !== null) clearTimeout(this.timer);
		this.timer = this.pending = null;
		this.editor.colorScopeSample = null;
	}

	private publish(): void {
		const { editor, pending } = this;
		this.timer = this.pending = null;
		if (!pending || !editor.colorScopesActive) return;
		const { width, height } = SCOPE_SAMPLE_SIZE_PAUSED;
		const sample = captureScopeSample(pending.source, width, height);
		if (!sample) return;
		this.lastCapture = performance.now();
		editor.colorScopeSample = { source: sample.canvas, itemId: pending.pageID, image: null };
	}
}
