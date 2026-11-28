/**
 * Clip effect model for the OpenPost Video Editor.
 *
 * Every effect is a GPU-pipeline instance, addressed by registry id with typed
 * params (see effects/gpu/registry.ts) and rendered through the WebGL2
 * compositor. Each instance carries a stable id (so undo and the panel can
 * address one effect) and an enabled flag, like FreeCut's `ItemEffect` (MIT).
 */

export interface GpuEffect {
	type: 'gpu';
	id: string;
	enabled: boolean;
	effectId: string;
	params: Record<string, number | string | boolean>;
}

export type ItemEffect = GpuEffect;
