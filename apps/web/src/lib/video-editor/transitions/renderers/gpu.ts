/**
 * Ported from FreeCut (MIT) - src/shared/timeline/transitions/renderers/gpu.ts
 */
/**
 * GPU Transition Renderers
 *
 * Registers WebGPU-accelerated transitions into the transition registry.
 * Each GPU transition provides:
 * - renderCanvas: Canvas 2D fallback for non-GPU environments
 * - gpuTransitionId: ID for GPU-accelerated rendering via TransitionPipeline
 */

import type { TransitionRegistry, TransitionRenderer } from '../registry';
import type { TransitionDefinition, WipeDirection } from '../types';

const ALL_TIMINGS = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier'] as const;

export function clamp01(v: number): number {
	return Math.max(0, Math.min(1, v));
}

function smoothStep(edge0: number, edge1: number, x: number): number {
	const width = Math.max(edge1 - edge0, Number.EPSILON);
	const t = clamp01((x - edge0) / width);
	return t * t * (3 - 2 * t);
}

function getNumericProperty(
	properties: Record<string, unknown> | undefined,
	key: string,
	fallback: number
): number {
	const value = properties?.[key];
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return fallback;
	}
	return value;
}

export function seededRandom(seed: number): number {
	const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453123;
	return x - Math.floor(x);
}

function fadeOpacity(progress: number, isOutgoing: boolean): number {
	return isOutgoing ? Math.cos((progress * Math.PI) / 2) : Math.sin((progress * Math.PI) / 2);
}

function crossDissolveT(progress: number): number {
	return 0.5 - 0.5 * Math.cos(clamp01(progress) * Math.PI);
}

function getCanvasTransitionFrame(
	leftCanvas: OffscreenCanvas,
	progress: number,
	canvas?: { width: number; height: number }
): { p: number; w: number; h: number; envelope: number } {
	const p = clamp01(progress);
	return {
		p,
		w: canvas?.width ?? leftCanvas.width,
		h: canvas?.height ?? leftCanvas.height,
		envelope: Math.sin(p * Math.PI)
	};
}

function renderCrossDissolveCanvas(
	ctx: OffscreenCanvasRenderingContext2D,
	leftCanvas: OffscreenCanvas,
	rightCanvas: OffscreenCanvas,
	progress: number,
	canvas?: { width: number; height: number }
): void {
	const t = crossDissolveT(progress);
	const w = canvas?.width ?? leftCanvas.width;
	const h = canvas?.height ?? leftCanvas.height;

	ctx.save();
	ctx.globalCompositeOperation = 'copy';
	ctx.globalAlpha = 1;
	ctx.drawImage(leftCanvas, 0, 0, w, h);
	ctx.globalCompositeOperation = 'source-over';
	ctx.globalAlpha = t;
	ctx.drawImage(rightCanvas, 0, 0, w, h);
	ctx.restore();
}

function renderDipToColorCanvas(
	ctx: OffscreenCanvasRenderingContext2D,
	leftCanvas: OffscreenCanvas,
	rightCanvas: OffscreenCanvas,
	progress: number,
	canvas?: { width: number; height: number },
	properties?: Record<string, unknown>
): void {
	const p = clamp01(progress);
	const w = canvas?.width ?? leftCanvas.width;
	const h = canvas?.height ?? leftCanvas.height;
	const colorWeight = p < 0.5 ? smoothStep(0, 0.5, p) : 1 - smoothStep(0.5, 1, p);
	const color = properties?.color;
	const rgb = Array.isArray(color) ? color : [0, 0, 0];
	const r = Math.round(clamp01(typeof rgb[0] === 'number' ? rgb[0] : 0) * 255);
	const g = Math.round(clamp01(typeof rgb[1] === 'number' ? rgb[1] : 0) * 255);
	const b = Math.round(clamp01(typeof rgb[2] === 'number' ? rgb[2] : 0) * 255);

	ctx.save();
	ctx.globalCompositeOperation = 'copy';
	ctx.globalAlpha = 1;
	ctx.drawImage(p < 0.5 ? leftCanvas : rightCanvas, 0, 0, w, h);
	ctx.globalCompositeOperation = 'source-over';
	ctx.globalAlpha = colorWeight;
	ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
	ctx.fillRect(0, 0, w, h);
	ctx.restore();
}

function traceSparklePath(
	ctx: OffscreenCanvasRenderingContext2D,
	x: number,
	y: number,
	radius: number,
	innerRadius: number,
	rotation: number
): void {
	ctx.beginPath();
	for (let i = 0; i < 8; i += 1) {
		const angle = rotation + (Math.PI / 4) * i;
		const r = i % 2 === 0 ? radius : innerRadius;
		const px = x + Math.cos(angle) * r;
		const py = y + Math.sin(angle) * r;
		if (i === 0) {
			ctx.moveTo(px, py);
		} else {
			ctx.lineTo(px, py);
		}
	}
	ctx.closePath();
}

function fillSparkleShape(
	ctx: OffscreenCanvasRenderingContext2D,
	x: number,
	y: number,
	radius: number,
	innerRadius: number,
	rotation: number,
	stretchX = 1,
	stretchY = 1
): void {
	ctx.save();
	ctx.translate(x, y);
	ctx.rotate(rotation);
	ctx.scale(stretchX, stretchY);
	traceSparklePath(ctx, 0, 0, radius, innerRadius, 0);
	ctx.fill();
	ctx.restore();
}

let sparkleScratchCanvas: OffscreenCanvas | null = null;

function getSparkleScratchCanvas(width: number, height: number): OffscreenCanvas {
	if (!sparkleScratchCanvas) sparkleScratchCanvas = new OffscreenCanvas(width, height);
	if (sparkleScratchCanvas.width !== width) sparkleScratchCanvas.width = width;
	if (sparkleScratchCanvas.height !== height) sparkleScratchCanvas.height = height;
	return sparkleScratchCanvas;
}

function renderSparklesCanvas(
	ctx: OffscreenCanvasRenderingContext2D,
	leftCanvas: OffscreenCanvas,
	rightCanvas: OffscreenCanvas,
	progress: number,
	canvas?: { width: number; height: number },
	properties?: Record<string, unknown>
): void {
	const p = clamp01(progress);
	const w = canvas?.width ?? leftCanvas.width;
	const h = canvas?.height ?? leftCanvas.height;
	if (p <= 0) {
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		return;
	}
	if (p >= 1) {
		ctx.drawImage(rightCanvas, 0, 0, w, h);
		return;
	}
	const sparkleScale = Math.max(0.55, getNumericProperty(properties, 'sparkleScale', 1));
	const intensity = Math.max(0.35, getNumericProperty(properties, 'intensity', 1));
	const density = Math.max(0.5, getNumericProperty(properties, 'density', 1));
	const glow = Math.max(0, getNumericProperty(properties, 'glow', 1));
	const outgoingHold = 1 - smoothStep(0.74, 1, p);

	ctx.save();
	ctx.drawImage(rightCanvas, 0, 0, w, h);
	ctx.restore();

	const leftLayer = getSparkleScratchCanvas(w, h);
	const leftCtx = leftLayer.getContext('2d');
	if (!leftCtx) {
		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, true);
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		ctx.restore();
		return;
	}

	leftCtx.clearRect(0, 0, w, h);
	leftCtx.save();
	leftCtx.drawImage(leftCanvas, 0, 0, w, h);
	leftCtx.restore();

	const sparkleCount = Math.round(24 + density * 22);
	const glowBursts: Array<{
		x: number;
		y: number;
		radius: number;
		alpha: number;
		veilRadius: number;
	}> = [];

	for (let i = 0; i < sparkleCount; i += 1) {
		const seed = i + 1;
		const revealPoint = Math.min(
			0.94,
			0.04 + seededRandom(seed * 31.7) * 0.72 + seededRandom(seed * 7.9) * 0.16
		);
		const igniteDuration = 0.14 + seededRandom(seed * 41.9) * 0.18;
		const igniteProgress = clamp01((p - revealPoint) / igniteDuration);
		const igniteIn = smoothStep(0, 0.16, igniteProgress);
		const igniteOut = 1 - smoothStep(0.3, 0.95, igniteProgress);
		const activation = igniteIn * igniteOut;
		const afterglow = smoothStep(0.06, 0.72, igniteProgress);
		if (activation <= 0.01 && afterglow <= 0.02) continue;

		const twinklePhase =
			igniteProgress * (3.6 + seededRandom(seed * 5.3) * 3.8) + seededRandom(seed * 11.1);
		const twinkle = 0.35 + 0.65 * ((Math.sin(twinklePhase * Math.PI * 2) + 1) / 2);
		const alpha = Math.min(1, activation * twinkle * intensity);
		const breakupAlpha = Math.min(1, afterglow * (0.25 + twinkle * 0.35) * intensity);

		const baseX = seededRandom(seed * 13.1) * w;
		const baseY = seededRandom(seed * 17.9) * h;
		const sizeSeed = Math.pow(seededRandom(seed * 19.7), 0.55);
		const radius = (4 + sizeSeed * 34) * sparkleScale * (0.55 + activation * 1.15);
		const angle = seededRandom(seed * 23.3) * Math.PI * 2;
		const dirX = Math.cos(angle);
		const dirY = Math.sin(angle);
		const drift = (10 + sizeSeed * 28) * activation;
		const orbitRadius = (3 + sizeSeed * 10) * activation;
		const orbitAngle = angle + igniteProgress * (2.4 + seededRandom(seed * 29.1) * 4.5) * Math.PI;
		const x = baseX + dirX * drift + Math.cos(orbitAngle) * orbitRadius;
		const y = baseY + dirY * drift + Math.sin(orbitAngle) * orbitRadius * 0.8;
		const rotation = angle + igniteProgress * (2 + sizeSeed * 3.5) * Math.PI;

		leftCtx.save();
		leftCtx.globalCompositeOperation = 'destination-out';
		leftCtx.globalAlpha = alpha;
		leftCtx.fillStyle = 'rgba(0, 0, 0, 1)';
		fillSparkleShape(leftCtx, x, y, radius, radius * 0.24, rotation);

		leftCtx.globalAlpha = alpha * 0.46;
		fillSparkleShape(
			leftCtx,
			x - dirX * radius * 0.9,
			y - dirY * radius * 0.9,
			radius * 0.78,
			radius * 0.14,
			rotation - 0.45,
			1.9,
			0.58
		);

		leftCtx.globalAlpha = alpha * 0.22;
		fillSparkleShape(
			leftCtx,
			x - dirX * radius * 1.55,
			y - dirY * radius * 1.55,
			radius * 0.52,
			radius * 0.12,
			rotation - 0.7,
			2.4,
			0.42
		);

		const dustCount = 3 + Math.round(sizeSeed * 2);
		leftCtx.globalAlpha = breakupAlpha * 0.08;
		for (let dustIndex = 0; dustIndex < dustCount; dustIndex += 1) {
			const dustSeed = seed * 53.1 + dustIndex * 7.3;
			const dustAngle = seededRandom(dustSeed) * Math.PI * 2;
			const dustDistance = radius * (1.3 + seededRandom(dustSeed * 1.7) * 2.1) * (0.5 + afterglow);
			const dustRadius = radius * (0.14 + seededRandom(dustSeed * 2.9) * 0.24) * (0.55 + afterglow);
			leftCtx.beginPath();
			leftCtx.arc(
				x + Math.cos(dustAngle) * dustDistance,
				y + Math.sin(dustAngle) * dustDistance * 0.85,
				dustRadius,
				0,
				Math.PI * 2
			);
			leftCtx.fill();
		}

		leftCtx.beginPath();
		leftCtx.arc(x, y, radius * 0.24, 0, Math.PI * 2);
		leftCtx.fill();
		leftCtx.restore();

		glowBursts.push({
			x,
			y,
			radius: radius * 2.6,
			alpha: Math.min(1, alpha + breakupAlpha * 0.45),
			veilRadius: radius * 5.4
		});
	}

	if (glowBursts.length > 0 && glow > 0) {
		ctx.save();
		ctx.globalCompositeOperation = 'screen';
		for (const burst of glowBursts) {
			const veil = ctx.createRadialGradient(
				burst.x,
				burst.y,
				0,
				burst.x,
				burst.y,
				burst.veilRadius
			);
			veil.addColorStop(0, `rgba(255, 245, 228, ${0.12 * burst.alpha * glow})`);
			veil.addColorStop(0.45, `rgba(255, 226, 184, ${0.06 * burst.alpha * glow})`);
			veil.addColorStop(1, 'rgba(255, 214, 165, 0)');
			ctx.fillStyle = veil;
			ctx.fillRect(
				burst.x - burst.veilRadius,
				burst.y - burst.veilRadius,
				burst.veilRadius * 2,
				burst.veilRadius * 2
			);
		}
		ctx.restore();
	}

	ctx.save();
	ctx.globalAlpha = outgoingHold;
	ctx.drawImage(leftLayer, 0, 0);
	ctx.restore();

	if (glowBursts.length === 0 || glow <= 0) {
		return;
	}

	ctx.save();
	ctx.globalCompositeOperation = 'lighter';
	for (const burst of glowBursts) {
		const gradient = ctx.createRadialGradient(burst.x, burst.y, 0, burst.x, burst.y, burst.radius);
		gradient.addColorStop(0, `rgba(255, 252, 240, ${0.38 * burst.alpha * glow})`);
		gradient.addColorStop(0.32, `rgba(255, 224, 170, ${0.26 * burst.alpha * glow})`);
		gradient.addColorStop(1, 'rgba(255, 210, 150, 0)');
		ctx.fillStyle = gradient;
		ctx.fillRect(
			burst.x - burst.radius,
			burst.y - burst.radius,
			burst.radius * 2,
			burst.radius * 2
		);
	}
	ctx.restore();
}

const dissolveRenderer: TransitionRenderer = {
	gpuTransitionId: 'dissolve',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas) {
		renderCrossDissolveCanvas(ctx, leftCanvas, rightCanvas, progress, canvas);
	}
};

const dissolveDef: TransitionDefinition = {
	id: 'dissolve',
	label: 'Cross Dissolve',
	description: 'Smooth opacity blend between clips',
	category: 'dissolve',
	icon: 'Blend',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 30,
	minDuration: 10,
	maxDuration: 90
};

const additiveDissolveRenderer: TransitionRenderer = {
	gpuTransitionId: 'additiveDissolve',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas) {
		const p = clamp01(progress);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		ctx.save();
		ctx.globalCompositeOperation = 'copy';
		ctx.globalAlpha = 1 - p;
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		ctx.globalCompositeOperation = 'lighter';
		ctx.globalAlpha = p;
		ctx.drawImage(rightCanvas, 0, 0, w, h);
		ctx.restore();
	}
};

const additiveDissolveDef: TransitionDefinition = {
	id: 'additiveDissolve',
	label: 'Additive Dissolve',
	description: 'Bright additive blend that flashes through overlapping highlights',
	category: 'dissolve',
	icon: 'Layers',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 30,
	minDuration: 10,
	maxDuration: 90
};

const blurDissolveRenderer: TransitionRenderer = {
	gpuTransitionId: 'blurDissolve',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		const p = clamp01(progress);
		const envelope = Math.sin(p * Math.PI);
		const strength = getNumericProperty(properties, 'strength', 9);
		ctx.save();
		ctx.filter = `blur(${(envelope * strength).toFixed(2)}px)`;
		renderCrossDissolveCanvas(ctx, leftCanvas, rightCanvas, p, canvas);
		ctx.restore();
	}
};

const blurDissolveDef: TransitionDefinition = {
	id: 'blurDissolve',
	label: 'Blur Dissolve',
	description: 'Cross dissolve with a soft midpoint blur',
	category: 'dissolve',
	icon: 'Droplet',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 30,
	minDuration: 10,
	maxDuration: 90,
	parameters: [
		{
			key: 'strength',
			label: 'Blur',
			type: 'number',
			defaultValue: 9,
			min: 0,
			max: 24,
			step: 0.5,
			unit: 'px',
			description: 'Maximum midpoint blur'
		}
	]
};

let bokehScratch: OffscreenCanvas | null = null;

function getBokehScratch(width: number, height: number): OffscreenCanvas {
	if (!bokehScratch) bokehScratch = new OffscreenCanvas(width, height);
	if (bokehScratch.width !== width) bokehScratch.width = width;
	if (bokehScratch.height !== height) bokehScratch.height = height;
	return bokehScratch;
}

const bokehBlurRenderer: TransitionRenderer = {
	gpuTransitionId: 'bokehBlur',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		// Canvas 2D fallback: a round blur with the same focus pull, lift and switch at the middle.
		const { p, w, h } = getCanvasTransitionFrame(leftCanvas, progress, canvas);
		const focusLoss = smoothStep(0, 1, 1 - Math.abs(2 * p - 1));
		const blur = (getNumericProperty(properties, 'radius', 7) / 100) * h * 0.5 * focusLoss;
		const lift = 1 + getNumericProperty(properties, 'brightness', 0.06) * focusLoss;
		const t = smoothStep(0.46, 0.54, p);
		// Heavy Gaussian blurs have no high-frequency detail; blurring at half scale avoids
		// blowing the frame budget on the Canvas2D fallback while keeping the same look.
		if (blur > 6 && w >= 320 && h >= 180) {
			const sw = Math.max(1, Math.round(w / 2));
			const sh = Math.max(1, Math.round(h / 2));
			const halfBlur = blur / 2;
			const halfReach = halfBlur * 2;
			const scratch = getBokehScratch(sw, sh);
			const sctx = scratch.getContext('2d');
			if (sctx) {
				const drawHalf = (source: OffscreenCanvas) =>
					sctx.drawImage(source, -halfReach, -halfReach, sw + halfReach * 2, sh + halfReach * 2);
				sctx.save();
				sctx.filter = `blur(${halfBlur.toFixed(2)}px) brightness(${lift.toFixed(3)})`;
				sctx.globalCompositeOperation = 'copy';
				drawHalf(t < 1 ? leftCanvas : rightCanvas);
				if (t > 0 && t < 1) {
					sctx.globalCompositeOperation = 'source-over';
					sctx.globalAlpha = t;
					drawHalf(rightCanvas);
				}
				sctx.restore();
				ctx.save();
				ctx.globalCompositeOperation = 'copy';
				ctx.globalAlpha = 1;
				ctx.drawImage(scratch, 0, 0, w, h);
				ctx.restore();
				return;
			}
		}
		// Overscan by the blur's reach so the frame edges stay opaque.
		const reach = blur * 2;
		const draw = (source: OffscreenCanvas) =>
			ctx.drawImage(source, -reach, -reach, w + reach * 2, h + reach * 2);
		ctx.save();
		if (focusLoss > 0) ctx.filter = `blur(${blur.toFixed(2)}px) brightness(${lift.toFixed(3)})`;
		ctx.globalCompositeOperation = 'copy';
		draw(t < 1 ? leftCanvas : rightCanvas);
		if (t > 0 && t < 1) {
			ctx.globalCompositeOperation = 'source-over';
			ctx.globalAlpha = t;
			draw(rightCanvas);
		}
		ctx.restore();
	}
};

const bokehBlurDef: TransitionDefinition = {
	id: 'bokehBlur',
	label: 'Bokeh Blur',
	description: 'Quick lens defocus with hexagonal highlights that switches at its softest point',
	category: 'dissolve',
	icon: 'Aperture',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 14,
	minDuration: 6,
	maxDuration: 60,
	parameters: [
		{
			key: 'radius',
			label: 'Blur',
			type: 'number',
			defaultValue: 7,
			min: 0,
			max: 12,
			step: 0.5,
			unit: '%',
			description: 'Aperture radius at the midpoint, as a share of the frame height'
		},
		{
			key: 'brightness',
			label: 'Brightness',
			type: 'number',
			defaultValue: 0.06,
			min: 0,
			max: 0.5,
			step: 0.01,
			description: 'Highlight lift at the midpoint'
		}
	]
};

const dipToColorDissolveRenderer: TransitionRenderer = {
	gpuTransitionId: 'dipToColorDissolve',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		renderDipToColorCanvas(ctx, leftCanvas, rightCanvas, progress, canvas, properties);
	}
};

const dipToColorDissolveDef: TransitionDefinition = {
	id: 'dipToColorDissolve',
	label: 'Dip To Color Dissolve',
	description: 'Dissolve through a solid color, defaulting to black',
	category: 'dissolve',
	icon: 'Circle',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 30,
	minDuration: 10,
	maxDuration: 90,
	parameters: [
		{
			key: 'color',
			label: 'Color',
			type: 'color',
			defaultValue: [0, 0, 0],
			description: 'Color used at the midpoint of the dissolve',
			valueFormat: 'rgb-array'
		}
	]
};

const smoothCutRenderer: TransitionRenderer = {
	gpuTransitionId: 'smoothCut',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		const p = clamp01(progress);
		const envelope = Math.sin(p * Math.PI);
		const t = smoothStep(0.22, 0.78, p);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		const strength = getNumericProperty(properties, 'strength', 0.9);
		const drift = envelope * 4 * strength;
		const skew = 0.012 * envelope * strength;
		const driftPx = Math.round(drift);

		ctx.save();
		ctx.globalCompositeOperation = 'copy';
		ctx.globalAlpha = 1;
		ctx.setTransform(1, 0, -skew, 1, -driftPx, 0);
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		ctx.globalCompositeOperation = 'source-over';
		ctx.globalAlpha = t;
		ctx.setTransform(1, 0, skew, 1, driftPx, 0);
		ctx.drawImage(rightCanvas, 0, 0, w, h);
		ctx.restore();
	}
};

const smoothCutDef: TransitionDefinition = {
	id: 'smoothCut',
	label: 'Smooth Cut',
	description: 'Subtle liquid-warp blend for jump-cut style edits',
	category: 'dissolve',
	icon: 'Waves',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 18,
	minDuration: 6,
	maxDuration: 45,
	parameters: [
		{
			key: 'strength',
			label: 'Warp',
			type: 'number',
			defaultValue: 0.9,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Horizontal liquid warp strength'
		}
	]
};

const sparklesRenderer: TransitionRenderer = {
	gpuTransitionId: 'sparkles',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		renderSparklesCanvas(ctx, leftCanvas, rightCanvas, progress, canvas, properties);
	}
};

const sparklesDef: TransitionDefinition = {
	id: 'sparkles',
	label: 'Sparkles',
	description: 'Twinkling star bursts reveal the next clip',
	category: 'custom',
	icon: 'Sparkles',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 24,
	minDuration: 8,
	maxDuration: 72,
	parameters: [
		{
			key: 'sparkleScale',
			label: 'Size',
			type: 'number',
			defaultValue: 1,
			min: 0.25,
			max: 3,
			step: 0.05,
			description: 'Sparkle particle size'
		},
		{
			key: 'intensity',
			label: 'Intensity',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 2.5,
			step: 0.05,
			description: 'Overall sparkle brightness'
		},
		{
			key: 'density',
			label: 'Density',
			type: 'number',
			defaultValue: 1,
			min: 0.2,
			max: 3,
			step: 0.05,
			description: 'Amount of sparkle particles'
		},
		{
			key: 'glow',
			label: 'Glow',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Soft sparkle bloom'
		}
	]
};

const glitchRenderer: TransitionRenderer = {
	gpuTransitionId: 'glitch',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		const p = clamp01(progress);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		if (p <= 0 || p >= 1) {
			ctx.drawImage(p <= 0 ? leftCanvas : rightCanvas, 0, 0, w, h);
			return;
		}
		const intensity = Math.max(0, getNumericProperty(properties, 'intensity', 1));
		const blockSize = Math.max(6, getNumericProperty(properties, 'blockSize', 30));
		const rgbSplit = Math.max(0, getNumericProperty(properties, 'rgbSplit', 1));
		const envelope = Math.sin(p * Math.PI);
		renderCrossDissolveCanvas(ctx, leftCanvas, rightCanvas, p, canvas);
		const bandHeight = Math.max(2, Math.round(blockSize / 5));
		const bandCount = Math.ceil(h / bandHeight);
		for (let band = 0; band < bandCount; band += 1) {
			const y = band * bandHeight;
			const height = Math.min(bandHeight, h - y);
			const noise = seededRandom(band * 19.7 + Math.floor(p * 97));
			const source = noise < p ? rightCanvas : leftCanvas;
			const displacement =
				(seededRandom(band * 41.3 + Math.floor(p * 131)) - 0.5) * blockSize * intensity * envelope;
			ctx.drawImage(source, 0, y, w, height, displacement, y, w, height);
		}
		if (rgbSplit > 0 && envelope > 0) {
			const shift = Math.max(1, Math.round(rgbSplit * intensity * envelope * 3));
			ctx.save();
			ctx.globalAlpha = Math.min(0.2, 0.07 * rgbSplit * envelope);
			ctx.globalCompositeOperation = 'screen';
			ctx.filter = 'saturate(220%) hue-rotate(70deg)';
			ctx.drawImage(p < 0.5 ? leftCanvas : rightCanvas, shift, 0, w, h);
			ctx.restore();
		}
	}
};

const glitchDef: TransitionDefinition = {
	id: 'glitch',
	label: 'Glitch',
	description: 'Digital glitch with RGB split and block displacement',
	category: 'custom',
	icon: 'Zap',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 20,
	minDuration: 5,
	maxDuration: 60,
	parameters: [
		{
			key: 'intensity',
			label: 'Intensity',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Overall glitch displacement'
		},
		{
			key: 'blockSize',
			label: 'Blocks',
			type: 'number',
			defaultValue: 30,
			min: 6,
			max: 96,
			step: 1,
			unit: 'px',
			description: 'Digital block size'
		},
		{
			key: 'rgbSplit',
			label: 'RGB Split',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Color channel offset'
		}
	]
};

let pixelateScratch: OffscreenCanvas | null = null;

function getPixelateScratch(width: number, height: number): OffscreenCanvas {
	if (!pixelateScratch) pixelateScratch = new OffscreenCanvas(width, height);
	if (pixelateScratch.width !== width) pixelateScratch.width = width;
	if (pixelateScratch.height !== height) pixelateScratch.height = height;
	return pixelateScratch;
}

const pixelateRenderer: TransitionRenderer = {
	gpuTransitionId: 'pixelate',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas, properties) {
		const p = clamp01(progress);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		if (p <= 0 || p >= 1) {
			ctx.drawImage(p <= 0 ? leftCanvas : rightCanvas, 0, 0, w, h);
			return;
		}
		const maxBlockSize = Math.max(1, getNumericProperty(properties, 'maxBlockSize', 48));
		const blockSize = 1 + Math.sin(p * Math.PI) * (maxBlockSize - 1);
		const sampleWidth = Math.max(1, Math.ceil(w / blockSize));
		const sampleHeight = Math.max(1, Math.ceil(h / blockSize));
		const scratch = getPixelateScratch(sampleWidth, sampleHeight);
		const scratchContext = scratch.getContext('2d');
		if (!scratchContext) {
			renderCrossDissolveCanvas(ctx, leftCanvas, rightCanvas, p, canvas);
			return;
		}
		const mix = crossDissolveT(p);
		scratchContext.imageSmoothingEnabled = true;
		scratchContext.globalCompositeOperation = 'copy';
		scratchContext.globalAlpha = 1;
		scratchContext.drawImage(leftCanvas, 0, 0, sampleWidth, sampleHeight);
		scratchContext.globalCompositeOperation = 'source-over';
		scratchContext.globalAlpha = mix;
		scratchContext.drawImage(rightCanvas, 0, 0, sampleWidth, sampleHeight);
		scratchContext.globalAlpha = 1;
		ctx.save();
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(scratch, 0, 0, sampleWidth, sampleHeight, 0, 0, w, h);
		ctx.restore();
	}
};

const pixelateDef: TransitionDefinition = {
	id: 'pixelate',
	label: 'Pixelate',
	description: 'Mosaic pixelation dissolve between clips',
	category: 'custom',
	icon: 'Grid3x3',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 20,
	minDuration: 8,
	maxDuration: 60,
	parameters: [
		{
			key: 'maxBlockSize',
			label: 'Block Size',
			type: 'number',
			defaultValue: 48,
			min: 4,
			max: 160,
			step: 1,
			unit: 'px',
			description: 'Largest mosaic block size'
		}
	]
};

const chromaticRenderer: TransitionRenderer = {
	gpuTransitionId: 'chromatic',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, direction, canvas, properties) {
		// Canvas2D fallback keeps the directional sweep and adds a bounded color-shift echo.
		const p = clamp01(progress);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		const dir = direction ?? 'from-left';
		const spread = getNumericProperty(properties, 'spread', 1.5);
		const intensity = getNumericProperty(properties, 'intensity', 1);
		const envelope = Math.sin(p * Math.PI);
		const offset = Math.max(0, spread * intensity * envelope * 0.8);
		const [dx, dy] =
			dir === 'from-left'
				? [offset, 0]
				: dir === 'from-right'
					? [-offset, 0]
					: dir === 'from-top'
						? [0, offset]
						: [0, -offset];
		ctx.save();
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		ctx.beginPath();
		if (dir === 'from-left') ctx.rect(0, 0, w * p, h);
		else if (dir === 'from-right') ctx.rect(w * (1 - p), 0, w * p, h);
		else if (dir === 'from-top') ctx.rect(0, 0, w, h * p);
		else ctx.rect(0, h * (1 - p), w, h * p);
		ctx.clip();
		ctx.drawImage(rightCanvas, 0, 0, w, h);
		ctx.restore();

		if (offset > 0) {
			ctx.save();
			ctx.globalAlpha = Math.min(0.24, 0.08 * intensity * envelope);
			ctx.globalCompositeOperation = 'screen';
			ctx.filter = 'saturate(180%) hue-rotate(35deg)';
			ctx.drawImage(p < 0.5 ? leftCanvas : rightCanvas, dx, dy, w, h);
			ctx.restore();
		}
	}
};

const chromaticDef: TransitionDefinition = {
	id: 'chromatic',
	label: 'Chromatic',
	description: 'RGB channel split with directional sweep',
	category: 'custom',
	icon: 'Aperture',
	hasDirection: true,
	directions: ['from-left', 'from-right', 'from-top', 'from-bottom'],
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 25,
	minDuration: 10,
	maxDuration: 60,
	parameters: [
		{
			key: 'spread',
			label: 'Spread',
			type: 'number',
			defaultValue: 1.5,
			min: 0,
			max: 5,
			step: 0.05,
			description: 'Channel separation distance'
		},
		{
			key: 'intensity',
			label: 'Intensity',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Chromatic sweep strength'
		}
	]
};

const radialBlurRenderer: TransitionRenderer = {
	gpuTransitionId: 'radialBlur',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress) {
		// Canvas 2D fallback: crossfade
		const p = clamp01(progress);
		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, false);
		ctx.drawImage(rightCanvas, 0, 0);
		ctx.restore();

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, true);
		ctx.drawImage(leftCanvas, 0, 0);
		ctx.restore();
	}
};

const radialBlurDef: TransitionDefinition = {
	id: 'radialBlur',
	label: 'Radial Blur',
	description: 'Zoom and spin blur transition',
	category: 'custom',
	icon: 'CircleDot',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 25,
	minDuration: 10,
	maxDuration: 60,
	parameters: [
		{
			key: 'blurStrength',
			label: 'Blur',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Radial blur amount'
		},
		{
			key: 'spin',
			label: 'Spin',
			type: 'number',
			defaultValue: 0.3,
			min: -1.5,
			max: 1.5,
			step: 0.05,
			description: 'Rotational blur twist'
		}
	]
};

const liquidDistortRenderer: TransitionRenderer = {
	gpuTransitionId: 'liquidDistort',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, direction, canvas) {
		const { p, w, h, envelope } = getCanvasTransitionFrame(leftCanvas, progress, canvas);
		const offset = Math.sin(p * Math.PI * 2.4) * envelope * 5;
		const dir = direction ?? 'from-left';
		const [flowX, flowY] =
			dir === 'from-left'
				? [offset, -offset * 0.35]
				: dir === 'from-right'
					? [-offset, -offset * 0.35]
					: dir === 'from-top'
						? [-offset * 0.35, offset]
						: [-offset * 0.35, -offset];

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, false);
		ctx.drawImage(rightCanvas, flowX, flowY, w, h);
		ctx.restore();

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, true);
		ctx.drawImage(leftCanvas, -flowX * 0.65, -flowY * 0.65, w, h);
		ctx.restore();

		if (envelope <= 0.08) return;

		const gradient =
			dir === 'from-left'
				? ctx.createLinearGradient(0, 0, w, 0)
				: dir === 'from-right'
					? ctx.createLinearGradient(w, 0, 0, 0)
					: dir === 'from-top'
						? ctx.createLinearGradient(0, 0, 0, h)
						: ctx.createLinearGradient(0, h, 0, 0);
		gradient.addColorStop(0, `rgba(180, 225, 255, ${0.12 * envelope})`);
		gradient.addColorStop(0.5, `rgba(255, 255, 255, ${0.08 * envelope})`);
		gradient.addColorStop(1, 'rgba(180, 225, 255, 0)');
		ctx.save();
		ctx.globalCompositeOperation = 'screen';
		ctx.fillStyle = gradient;
		ctx.fillRect(0, 0, w, h);
		ctx.restore();
	}
};

const liquidDistortDef: TransitionDefinition = {
	id: 'liquidDistort',
	label: 'Liquid Distort',
	description: 'Fluid glass distortion with a turbulent reveal edge',
	category: 'custom',
	icon: 'Waves',
	hasDirection: true,
	directions: ['from-left', 'from-right', 'from-top', 'from-bottom'],
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 28,
	minDuration: 10,
	maxDuration: 90,
	parameters: [
		{
			key: 'intensity',
			label: 'Intensity',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 2.5,
			step: 0.05,
			description: 'Overall distortion strength'
		},
		{
			key: 'scale',
			label: 'Scale',
			type: 'number',
			defaultValue: 4.5,
			min: 1,
			max: 12,
			step: 0.1,
			description: 'Noise pattern scale'
		},
		{
			key: 'turbulence',
			label: 'Turbulence',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Fluid noise turbulence'
		},
		{
			key: 'chroma',
			label: 'Chroma',
			type: 'number',
			defaultValue: 0.75,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Color separation around distortion'
		},
		{
			key: 'swirl',
			label: 'Swirl',
			type: 'number',
			defaultValue: 0.8,
			min: 0,
			max: 2.5,
			step: 0.05,
			description: 'Curling warp motion'
		},
		{
			key: 'shine',
			label: 'Shine',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Specular highlight strength'
		}
	]
};

const lensWarpZoomRenderer: TransitionRenderer = {
	gpuTransitionId: 'lensWarpZoom',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas) {
		const { p, w, h, envelope } = getCanvasTransitionFrame(leftCanvas, progress, canvas);

		const drawScaled = (source: OffscreenCanvas, scale: number, alpha: number) => {
			const dw = w * scale;
			const dh = h * scale;
			ctx.save();
			ctx.globalAlpha = alpha;
			ctx.drawImage(source, (w - dw) / 2, (h - dh) / 2, dw, dh);
			ctx.restore();
		};

		drawScaled(rightCanvas, 1.18 - p * 0.18 + envelope * 0.02, fadeOpacity(p, false));
		drawScaled(leftCanvas, 1 + p * 0.18 + envelope * 0.03, fadeOpacity(p, true));

		if (envelope <= 0.08) return;

		const radius = Math.min(w, h) * (0.22 + p * 0.18);
		const glow = ctx.createRadialGradient(w / 2, h / 2, radius * 0.35, w / 2, h / 2, radius);
		glow.addColorStop(0, `rgba(255, 255, 255, ${0.12 * envelope})`);
		glow.addColorStop(0.55, `rgba(190, 225, 255, ${0.08 * envelope})`);
		glow.addColorStop(1, 'rgba(190, 225, 255, 0)');
		ctx.save();
		ctx.globalCompositeOperation = 'screen';
		ctx.fillStyle = glow;
		ctx.fillRect(0, 0, w, h);
		ctx.restore();
	}
};

const lensWarpZoomDef: TransitionDefinition = {
	id: 'lensWarpZoom',
	label: 'Lens Warp Zoom',
	description: 'Punchy zoom with barrel warp, blur, and chromatic edge shimmer',
	category: 'custom',
	icon: 'ScanSearch',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 24,
	minDuration: 8,
	maxDuration: 72,
	parameters: [
		{
			key: 'zoomStrength',
			label: 'Zoom',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 2.5,
			step: 0.05,
			description: 'Zoom punch amount'
		},
		{
			key: 'warpStrength',
			label: 'Warp',
			type: 'number',
			defaultValue: 0.75,
			min: 0,
			max: 2.5,
			step: 0.05,
			description: 'Barrel warp strength'
		},
		{
			key: 'blurStrength',
			label: 'Blur',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Lens blur amount'
		},
		{
			key: 'chroma',
			label: 'Chroma',
			type: 'number',
			defaultValue: 0.65,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Chromatic lens edge'
		},
		{
			key: 'vignette',
			label: 'Vignette',
			type: 'number',
			defaultValue: 0.7,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Edge darkening'
		},
		{
			key: 'glow',
			label: 'Glow',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Center glow intensity'
		}
	]
};

const lightLeakBurnRenderer: TransitionRenderer = {
	gpuTransitionId: 'lightLeakBurn',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, direction, canvas) {
		const p = clamp01(progress);
		const w = canvas?.width ?? leftCanvas.width;
		const h = canvas?.height ?? leftCanvas.height;
		const dir = (direction as WipeDirection) || 'from-left';
		const envelope = Math.sin(p * Math.PI);

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, false);
		ctx.drawImage(rightCanvas, 0, 0, w, h);
		ctx.restore();

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, true);
		ctx.drawImage(leftCanvas, 0, 0, w, h);
		ctx.restore();

		if (envelope <= 0.06) return;

		const gx =
			dir === 'from-right'
				? (1 - p) * w
				: dir === 'from-top' || dir === 'from-bottom'
					? w / 2
					: p * w;
		const gy =
			dir === 'from-bottom'
				? (1 - p) * h
				: dir === 'from-left' || dir === 'from-right'
					? h / 2
					: p * h;
		const radius = Math.max(w, h) * (0.28 + envelope * 0.22);
		const burn = ctx.createRadialGradient(gx, gy, 0, gx, gy, radius);
		burn.addColorStop(0, `rgba(255, 250, 220, ${0.42 * envelope})`);
		burn.addColorStop(0.32, `rgba(255, 150, 70, ${0.28 * envelope})`);
		burn.addColorStop(1, 'rgba(255, 105, 35, 0)');
		ctx.save();
		ctx.globalCompositeOperation = 'screen';
		ctx.fillStyle = burn;
		ctx.fillRect(0, 0, w, h);
		ctx.restore();
	}
};

const lightLeakBurnDef: TransitionDefinition = {
	id: 'lightLeakBurn',
	label: 'Light Leak Burn',
	description: 'Hot overexposed burn sweep with organic warm bloom',
	category: 'custom',
	icon: 'Flame',
	hasDirection: true,
	directions: ['from-left', 'from-right', 'from-top', 'from-bottom'],
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 26,
	minDuration: 8,
	maxDuration: 90,
	parameters: [
		{
			key: 'intensity',
			label: 'Intensity',
			type: 'number',
			defaultValue: 1.25,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Overall burn strength'
		},
		{
			key: 'spread',
			label: 'Spread',
			type: 'number',
			defaultValue: 1,
			min: 0.2,
			max: 3,
			step: 0.05,
			description: 'Leak bloom width'
		},
		{
			key: 'warmth',
			label: 'Warmth',
			type: 'number',
			defaultValue: 0.75,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Orange heat tint'
		},
		{
			key: 'burn',
			label: 'Burn',
			type: 'number',
			defaultValue: 1.1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Overexposed hotspot'
		},
		{
			key: 'grain',
			label: 'Grain',
			type: 'number',
			defaultValue: 0.5,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Analog grain amount'
		}
	]
};

const filmGateSlipRenderer: TransitionRenderer = {
	gpuTransitionId: 'filmGateSlip',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _direction, canvas) {
		const { p, w, h, envelope } = getCanvasTransitionFrame(leftCanvas, progress, canvas);
		const frame = Math.floor(p * 18);
		const jitter = (seededRandom(frame * 17.3) - 0.5) * envelope;
		const slip = (p - 0.5) * envelope * h * 0.08;
		const shake = jitter * 8;

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, false);
		ctx.drawImage(rightCanvas, -shake * 0.5, -slip * 0.55, w, h);
		ctx.restore();

		ctx.save();
		ctx.globalAlpha = fadeOpacity(p, true);
		ctx.drawImage(leftCanvas, shake, slip, w, h);
		ctx.restore();

		if (envelope <= 0.08) return;

		ctx.save();
		ctx.globalCompositeOperation = 'screen';
		ctx.fillStyle = `rgba(255, 245, 220, ${0.08 * envelope})`;
		ctx.fillRect(0, 0, w, h);
		ctx.fillStyle = `rgba(255, 255, 255, ${0.14 * envelope})`;
		ctx.fillRect(0, 0, w, h * 0.045);
		ctx.fillRect(0, h * 0.955, w, h * 0.045);
		ctx.restore();
	}
};

const filmGateSlipDef: TransitionDefinition = {
	id: 'filmGateSlip',
	label: 'Film Gate Slip',
	description: 'Analog frame slip with exposure flicker and gate-edge flash',
	category: 'custom',
	icon: 'Film',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 22,
	minDuration: 8,
	maxDuration: 72,
	parameters: [
		{
			key: 'slip',
			label: 'Slip',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Vertical frame slip'
		},
		{
			key: 'shake',
			label: 'Shake',
			type: 'number',
			defaultValue: 1,
			min: 0,
			max: 3,
			step: 0.05,
			description: 'Gate jitter amount'
		},
		{
			key: 'exposure',
			label: 'Exposure',
			type: 'number',
			defaultValue: 0.85,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Exposure flicker'
		},
		{
			key: 'gateWidth',
			label: 'Gate Width',
			type: 'number',
			defaultValue: 0.075,
			min: 0,
			max: 0.2,
			step: 0.005,
			description: 'Film gate edge width'
		},
		{
			key: 'grain',
			label: 'Grain',
			type: 'number',
			defaultValue: 0.6,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Film grain amount'
		},
		{
			key: 'chroma',
			label: 'Chroma',
			type: 'number',
			defaultValue: 0.55,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Analog color offset'
		},
		{
			key: 'roll',
			label: 'Roll',
			type: 'number',
			defaultValue: 0.75,
			min: 0,
			max: 2,
			step: 0.05,
			description: 'Rolling frame drift'
		}
	]
};

export function registerGpuTransitions(registry: TransitionRegistry): void {
	registry.register('dissolve', dissolveDef, dissolveRenderer);
	registry.register('additiveDissolve', additiveDissolveDef, additiveDissolveRenderer);
	registry.register('blurDissolve', blurDissolveDef, blurDissolveRenderer);
	registry.register('bokehBlur', bokehBlurDef, bokehBlurRenderer);
	registry.register('dipToColorDissolve', dipToColorDissolveDef, dipToColorDissolveRenderer);
	registry.register('smoothCut', smoothCutDef, smoothCutRenderer);
	registry.register('sparkles', sparklesDef, sparklesRenderer);
	registry.register('glitch', glitchDef, glitchRenderer);
	registry.register('pixelate', pixelateDef, pixelateRenderer);
	registry.register('chromatic', chromaticDef, chromaticRenderer);
	registry.register('radialBlur', radialBlurDef, radialBlurRenderer);
	registry.register('liquidDistort', liquidDistortDef, liquidDistortRenderer);
	registry.register('lensWarpZoom', lensWarpZoomDef, lensWarpZoomRenderer);
	registry.register('lightLeakBurn', lightLeakBurnDef, lightLeakBurnRenderer);
	registry.register('filmGateSlip', filmGateSlipDef, filmGateSlipRenderer);
}
