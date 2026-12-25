/**
 * Ported from FreeCut (MIT) - src/shared/timeline/transitions/registry.ts
 */
/**
 * Transition Registry
 *
 * Map-based registry for transition definitions and renderers.
 * Follows the same pattern as src/features/gpu/graph/node-registry.ts.
 *
 * Each registered transition has:
 * - A TransitionDefinition (metadata for UI)
 * - A TransitionRenderer (canvas/GPU render logic for export and preview)
 */

import type { TransitionDefinition, WipeDirection, SlideDirection, FlipDirection } from './types';
import { isDefinitionReference, type DefinitionSound } from '../definitions/types';
import { createLogger } from '@openpost/editor-shared/workspace';

const log = createLogger('TransitionRegistry');

/**
 * Renderer interface for transitions.
 * Each registered transition must provide this.
 */
export interface TransitionRenderer {
	/**
	 * Render the transition onto a Canvas 2D context (for export).
	 * @param ctx - Output canvas context
	 * @param leftCanvas - Pre-rendered outgoing clip
	 * @param rightCanvas - Pre-rendered incoming clip
	 * @param progress - Transition progress (0-1)
	 * @param direction - Optional direction
	 * @param canvas - Canvas dimensions { width, height }
	 * @param properties - Optional custom properties
	 */
	renderCanvas?(
		ctx: OffscreenCanvasRenderingContext2D,
		leftCanvas: OffscreenCanvas,
		rightCanvas: OffscreenCanvas,
		progress: number,
		direction?: WipeDirection | SlideDirection | FlipDirection,
		canvas?: { width: number; height: number },
		properties?: Record<string, unknown>,
		/** Size the project is authored at, when the canvas is a scaled preview of it. */
		reference?: { width: number; height: number }
	): void;

	/** GPU transition ID for WebGPU-accelerated rendering via TransitionPipeline */
	gpuTransitionId?: string;

	/** Whether the GPU transition can render these properties; otherwise the canvas renderer runs. */
	usesGpu?(properties?: Record<string, unknown>): boolean;
}

/**
 * Entry stored in the registry for each transition.
 */
interface TransitionRegistryEntry {
	definition: TransitionDefinition;
	renderer: TransitionRenderer;
	/** A project's own transition may bring a sound for the cut. */
	sound?: DefinitionSound;
}

/** Stands in for a project's transition that is missing or refused, so an export never fails. */
const PLAIN_CUT: TransitionRenderer = {
	renderCanvas: (context, left, right, progress) =>
		context.drawImage(
			progress < 0.5 ? left : right,
			0,
			0,
			context.canvas.width,
			context.canvas.height
		)
};

/**
 * Transition Registry class.
 * Stores transition definitions and renderers by presentation ID.
 */
export class TransitionRegistry {
	private entries: Map<string, TransitionRegistryEntry> = new Map();
	/** Defined in projects. Kept apart, so built-in catalogues never list them. */
	private readonly custom = new Map<string, TransitionRegistryEntry>();

	/**
	 * Register a transition with its definition and renderer.
	 */
	register(id: string, definition: TransitionDefinition, renderer: TransitionRenderer): void {
		if (this.entries.has(id)) {
			log.warn(`Transition "${id}" is being overwritten`);
		}
		this.entries.set(id, { definition, renderer });
	}

	registerCustom(
		id: string,
		definition: TransitionDefinition,
		renderer: TransitionRenderer,
		sound?: DefinitionSound
	): void {
		this.custom.set(id, { definition, renderer, sound });
	}

	removeCustom(id: string): void {
		this.custom.delete(id);
	}

	/** The sound a project's own transition plays at its cut. */
	getSound(id: string): DefinitionSound | undefined {
		return this.custom.get(id)?.sound;
	}

	/**
	 * Get just the renderer for a transition ID.
	 */
	getRenderer(id: string): TransitionRenderer | undefined {
		const entry = this.entries.get(id) ?? this.custom.get(id);
		return entry?.renderer ?? (isDefinitionReference(id) ? PLAIN_CUT : undefined);
	}

	/**
	 * Get just the definition for a transition ID.
	 */
	getDefinition(id: string): TransitionDefinition | undefined {
		return (this.entries.get(id) ?? this.custom.get(id))?.definition;
	}

	/**
	 * Check if a transition ID is registered.
	 */
	has(id: string): boolean {
		return this.entries.has(id) || this.custom.has(id);
	}

	/**
	 * Get all definitions (for UI listing).
	 */
	getDefinitions(): TransitionDefinition[] {
		return Array.from(this.entries.values()).map((e) => e.definition);
	}
}

/**
 * Global singleton transition registry.
 */
export const transitionRegistry = new TransitionRegistry();
