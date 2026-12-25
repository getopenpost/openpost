import { abortable } from '#lib/abortable.ts';
import { renderCurvedText } from './curved-text';
import type { FabricModule, FabricObject } from './fabric-types';
import type { ImageEditorLayer } from './types';

/** Puts the drawn curve into its text object. Drawing one waits for the browser, so it can go stale. */
export class CurvedTextObjects {
	private readonly versions = new WeakMap<FabricObject, number>();
	private readonly stale = new WeakSet<FabricObject>();

	constructor(private readonly onMissingFont: (assetID: string, layerID: string) => void) {}

	needsRefresh(object: FabricObject): boolean {
		return this.stale.has(object);
	}

	async refresh(
		object: FabricObject,
		layer: ImageEditorLayer,
		signal: AbortSignal
	): Promise<boolean> {
		if (!layer.text?.curve || layer.text.curve.type === 'none' || !('path' in object)) return false;
		// SAFETY: curved text is created as Fabric IText.
		const text = object as InstanceType<FabricModule['IText']>;
		const version = (this.versions.get(object) ?? 0) + 1;
		this.versions.set(object, version);
		// Accepted canvas edits can outlive their signal. Retry until their pixels are installed.
		this.stale.add(object);
		if (signal.aborted) return false;
		let rendered: Awaited<ReturnType<typeof renderCurvedText>>;
		try {
			rendered = await abortable(
				renderCurvedText(layer.text, text, {
					onMissingFont: (assetID) => {
						if (!signal.aborted) this.onMissingFont(assetID, layer.id);
					}
				}),
				signal,
				() => new DOMException('Rendering cancelled.', 'AbortError')
			);
		} catch (error) {
			if (signal.aborted) return false;
			throw error;
		}
		if (signal.aborted || this.versions.get(object) !== version) return false;
		const { image, left, top, width, height } = rendered;
		Object.assign(text, {
			_renderText: (context: CanvasRenderingContext2D) => {
				context.drawImage(image, left, top, width, height);
			},
			_renderTextDecoration: () => {}
		});
		text.dirty = true;
		this.stale.delete(object);
		return true;
	}
}
