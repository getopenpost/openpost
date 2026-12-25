import { m } from '#lib/paraglide/messages.js';
import type { ImageEditorController } from './editor.svelte';
import type { OpenPostFabricAdapter } from './fabric-adapter';
import type { FullResolutionPage } from './full-resolution';
import type { ImageEditorPixelGrid } from './pixel-grid';
import type { SelectionPoint } from './selection';

interface EyedropperSample {
	point: SelectionPoint;
	color: string;
	alpha: number;
	grid: ImageEditorPixelGrid;
}

interface EyedropperEnvironment {
	editor: ImageEditorController;
	adapter: () => OpenPostFabricAdapter | null;
	announce: (message: string) => void;
}

const ARROWS = new Map([
	['ArrowLeft', { x: -1, y: 0 }],
	['ArrowRight', { x: 1, y: 0 }],
	['ArrowUp', { x: 0, y: -1 }],
	['ArrowDown', { x: 0, y: 1 }]
]);

/** Reads colors from the page at its own size, under the pointer or a cursor moved with arrow keys. */
export class ImageEditorEyedropper {
	sample = $state.raw<EyedropperSample | null>(null);
	/** Where the arrow keys put it. While set, a pointer leaving the page changes nothing. */
	keyboardPoint = $state.raw<SelectionPoint | null>(null);
	private frame: number | undefined;
	private pending: SelectionPoint | null = null;

	constructor(private readonly environment: EyedropperEnvironment) {}

	/** The sampled color, with its opacity when it has one. */
	get css(): string {
		if (!this.sample) return '';
		const { color, alpha } = this.sample;
		return alpha === 255 ? color : `${color}${alpha.toString(16).padStart(2, '0')}`;
	}

	/** Shows the color at a point. `commit` also uses it. */
	read(point: SelectionPoint, commit: boolean): void {
		const { editor } = this.environment;
		const adapter = this.environment.adapter();
		if (!adapter) return;
		const activeID = editor.selectedLayerIDs.at(-1);
		const pageID = editor.activePageID;
		const read = (page: FullResolutionPage) =>
			editor.sampleAllLayers || !activeID
				? page.samplePage(point)
				: page.sampleLayer(activeID, point);
		const grid = adapter.readPixelsNow(read);
		if (grid) return this.show(grid, point, commit);
		// The first sample waits until the page is drawn at its own size.
		void adapter.readPixels(read).then((late) => {
			if (late && editor.activePageID === pageID) this.show(late, point, commit);
		});
	}

	/** Follows a pointer, one color per frame. */
	follow(point: SelectionPoint): void {
		this.pending = point;
		this.frame ??= requestAnimationFrame(() => {
			this.frame = undefined;
			const { pending } = this;
			this.pending = null;
			if (pending) this.read(pending, false);
		});
	}

	/** Moves the keyboard cursor. Returns whether the key was one of its own. */
	move(event: KeyboardEvent, from: SelectionPoint | null): boolean {
		const direction = ARROWS.get(event.key);
		const { editor } = this.environment;
		if (!direction || editor.activeTool !== 'eyedropper' || !editor.document) return false;
		const { width, height } = editor.activePageDimensions;
		const current = this.currentPoint(from);
		const step = event.shiftKey ? 10 : 1;
		this.keyboardPoint = {
			x: Math.max(0, Math.min(width - 1, current.x + direction.x * step)),
			y: Math.max(0, Math.min(height - 1, current.y + direction.y * step))
		};
		this.read(this.keyboardPoint, false);
		return true;
	}

	/** Uses the color under the keyboard cursor. */
	pick(): void {
		this.keyboardPoint = this.currentPoint(null);
		this.read(this.keyboardPoint, true);
	}

	reset(): void {
		this.keyboardPoint = null;
		this.sample = null;
	}

	dispose(): void {
		if (this.frame !== undefined) cancelAnimationFrame(this.frame);
	}

	private currentPoint(from: SelectionPoint | null): SelectionPoint {
		const { width, height } = this.environment.editor.activePageDimensions;
		return (
			this.keyboardPoint ??
			this.sample?.point ??
			from ?? { x: Math.floor(width / 2), y: Math.floor(height / 2) }
		);
	}

	private show(grid: ImageEditorPixelGrid, point: SelectionPoint, commit: boolean): void {
		const [red, green, blue, alpha = 0] = grid.centerPixel;
		const color = `#${[red, green, blue]
			.map((channel) => channel.toString(16).padStart(2, '0'))
			.join('')}`;
		this.sample = { point, color, alpha, grid };
		if (!commit) return;
		this.environment.editor.applySampledColor(color, alpha);
		this.environment.announce(
			m.image_editor_sampled_color_at_point({
				color: color.toUpperCase(),
				x: Math.floor(point.x),
				y: Math.floor(point.y)
			})
		);
	}
}
