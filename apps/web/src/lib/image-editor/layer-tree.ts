import type { ImageEditorLayer } from './types';

/** The layers of one page and what they inherit from the groups they are in. */
export class LayerTree {
	private readonly byID = new Map<string, ImageEditorLayer>();

	constructor(readonly layers: readonly ImageEditorLayer[] = []) {
		for (const layer of layers) if (!this.byID.has(layer.id)) this.byID.set(layer.id, layer);
	}

	get(id: string): ImageEditorLayer | undefined {
		return this.byID.get(id);
	}

	has(id: string): boolean {
		return this.byID.has(id);
	}

	isVisible(layer: ImageEditorLayer): boolean {
		return this.withAncestors(layer).every((item) => item.visible);
	}

	isLocked(layer: ImageEditorLayer): boolean {
		return this.withAncestors(layer).some((item) => item.locked);
	}

	rootID(layer: ImageEditorLayer): string {
		return this.withAncestors(layer).at(-1)!.id;
	}

	withDescendants(ids: readonly string[]): Set<string> {
		const expanded = new Set(ids);
		for (const layer of this.layers)
			if (this.withAncestors(layer).some((item) => expanded.has(item.id))) expanded.add(layer.id);
		return expanded;
	}

	private withAncestors(layer: ImageEditorLayer): ImageEditorLayer[] {
		const found = [layer];
		let parent = layer.parent_id ? this.byID.get(layer.parent_id) : undefined;
		while (parent && !found.includes(parent)) {
			found.push(parent);
			parent = parent.parent_id ? this.byID.get(parent.parent_id) : undefined;
		}
		return found;
	}
}
