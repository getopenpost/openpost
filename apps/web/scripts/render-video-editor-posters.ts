import { renderBackgroundCpu } from '../src/lib/video-editor/backgrounds/render';
import { ShaderBackgroundRenderer } from '../src/lib/video-editor/backgrounds/shader-renderer';
import {
	BACKGROUND_POSTERS,
	EFFECT_POSTERS
} from '../src/lib/video-editor/effects/preview/catalog-posters';
import { getEffectPreviewPoster } from '../src/lib/video-editor/effects/preview/effect-preview-engine';

function encodePoster(
	draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void
) {
	const canvas = document.createElement('canvas');
	canvas.width = 320;
	canvas.height = 180;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('Cannot create a poster canvas');
	draw(ctx, canvas.width, canvas.height);
	const encoded = canvas.toDataURL('image/webp', 0.88);
	if (!encoded.startsWith('data:image/webp;base64,')) throw new Error('Cannot encode WebP');
	return encoded.slice(encoded.indexOf(',') + 1);
}

export async function renderPosters() {
	const posters: Record<string, string> = {};
	const shaders = new ShaderBackgroundRenderer();
	try {
		for (const { id, background } of BACKGROUND_POSTERS) {
			posters[id] = encodePoster((ctx, width, height) => {
				if (background.kind === 'shader')
					ctx.drawImage(shaders.render(background, width, height, 0), 0, 0);
				else renderBackgroundCpu(ctx, background, width, height);
			});
		}
	} finally {
		shaders.dispose();
	}
	for (const { id, effects } of EFFECT_POSTERS) {
		const frame = await getEffectPreviewPoster(effects);
		if (!frame || frame.mode === 'fallback') throw new Error(`Cannot render ${id}`);
		posters[id] = encodePoster((ctx, width, height) =>
			ctx.drawImage(frame.canvas, 0, 0, width, height)
		);
	}
	return posters;
}
