/**
 * Ported from FreeCut (MIT) - src/shared/timeline/transitions/renderers/iris.ts
 */
/**
 * Iris Transition Renderer
 *
 * One Iris transition whose aperture is chosen with the `shape` property.
 * The circle keeps the GPU path; every other aperture renders on canvas.
 */

import type { TransitionRegistry, TransitionRenderer } from '../registry';
import type { TransitionDefinition, TransitionParameterOption } from '../types';

const ALL_TIMINGS = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 'cubic-bezier'] as const;

const IRIS_SHAPE_OPTIONS = [
	{ value: 'circle', label: 'Circle' },
	{ value: 'oval', label: 'Oval' },
	{ value: 'square', label: 'Square' },
	{ value: 'diamond', label: 'Diamond' },
	{ value: 'triangle', label: 'Triangle' },
	{ value: 'pentagon', label: 'Pentagon' },
	{ value: 'hexagon', label: 'Hexagon' },
	{ value: 'cross', label: 'Cross' },
	{ value: 'arrow', label: 'Arrow' },
	{ value: 'eye', label: 'Eye' }
] as const satisfies TransitionParameterOption[];

type IrisShape = (typeof IRIS_SHAPE_OPTIONS)[number]['value'];

const OUTGOING_DIM = 0.06;

interface Point {
	x: number;
	y: number;
}

function clamp01(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function irisShape(properties: Record<string, unknown> | undefined): IrisShape {
	const value = properties?.shape;
	return IRIS_SHAPE_OPTIONS.find((option) => option.value === value)?.value ?? 'circle';
}

function getIrisScale(progress: number, width: number, height: number): number {
	return clamp01(progress) * Math.max(width, height) * 1.45;
}

function polygonPoints(sides: number, rotation = -Math.PI / 2): Point[] {
	return Array.from({ length: sides }, (_, index) => {
		const angle = rotation + (index / sides) * Math.PI * 2;
		return {
			x: Math.cos(angle),
			y: Math.sin(angle)
		};
	});
}

function getUnitPoints(shape: IrisShape): Point[] {
	switch (shape) {
		case 'arrow':
			return [
				{ x: 0, y: -1 },
				{ x: 0.68, y: 1 },
				{ x: 0, y: 0.36 },
				{ x: -0.68, y: 1 }
			];
		case 'cross':
			return [
				{ x: -0.28, y: -1 },
				{ x: 0.28, y: -1 },
				{ x: 0.28, y: -0.28 },
				{ x: 1, y: -0.28 },
				{ x: 1, y: 0.28 },
				{ x: 0.28, y: 0.28 },
				{ x: 0.28, y: 1 },
				{ x: -0.28, y: 1 },
				{ x: -0.28, y: 0.28 },
				{ x: -1, y: 0.28 },
				{ x: -1, y: -0.28 },
				{ x: -0.28, y: -0.28 }
			];
		case 'diamond':
			return polygonPoints(4);
		case 'hexagon':
			return polygonPoints(6, 0);
		case 'pentagon':
			return polygonPoints(5);
		case 'square':
			return [
				{ x: -1, y: -1 },
				{ x: 1, y: -1 },
				{ x: 1, y: 1 },
				{ x: -1, y: 1 }
			];
		case 'triangle':
			return polygonPoints(3);
		default:
			return [];
	}
}

function getEllipseRadii(
	shape: IrisShape,
	width: number,
	height: number,
	scale: number
): { rx: number; ry: number } {
	if (shape === 'eye') {
		return { rx: scale * 1.02, ry: scale * 0.42 };
	}

	const aspect = width >= height ? 1.15 : 0.85;
	return { rx: scale * aspect, ry: scale * 0.72 };
}

function addAperturePath(
	path: Path2D,
	shape: IrisShape,
	width: number,
	height: number,
	progress: number
): void {
	const p = clamp01(progress);
	const centerX = width / 2;
	const centerY = height / 2;
	const scale = getIrisScale(p, width, height);

	if (shape === 'oval' || shape === 'eye') {
		const { rx, ry } = getEllipseRadii(shape, width, height, scale);
		if (shape === 'eye') {
			path.moveTo(centerX - rx, centerY);
			path.bezierCurveTo(
				centerX - rx * 0.5,
				centerY - ry,
				centerX + rx * 0.5,
				centerY - ry,
				centerX + rx,
				centerY
			);
			path.bezierCurveTo(
				centerX + rx * 0.5,
				centerY + ry,
				centerX - rx * 0.5,
				centerY + ry,
				centerX - rx,
				centerY
			);
			path.closePath();
			return;
		}

		path.ellipse(centerX, centerY, rx, ry, 0, 0, Math.PI * 2);
		return;
	}

	const points = getUnitPoints(shape);
	points.forEach((point, index) => {
		const x = centerX + point.x * scale;
		const y = centerY + point.y * scale;
		if (index === 0) {
			path.moveTo(x, y);
		} else {
			path.lineTo(x, y);
		}
	});
	path.closePath();
}

function maxCircleRadius(width: number, height: number): number {
	return Math.sqrt((width / 2) ** 2 + (height / 2) ** 2) * 1.2;
}

function renderCircle(
	ctx: OffscreenCanvasRenderingContext2D,
	leftCanvas: OffscreenCanvas,
	rightCanvas: OffscreenCanvas,
	progress: number,
	width: number,
	height: number
): void {
	ctx.save();
	ctx.globalAlpha = 0.85 + 0.15 * progress;
	ctx.drawImage(rightCanvas, 0, 0, width, height);
	ctx.restore();

	ctx.save();
	const clipPath = new Path2D();
	clipPath.rect(0, 0, width, height);
	clipPath.arc(width / 2, height / 2, progress * maxCircleRadius(width, height), 0, Math.PI * 2);
	ctx.clip(clipPath, 'evenodd');
	ctx.globalAlpha = 1 - 0.1 * progress;
	ctx.drawImage(leftCanvas, 0, 0, width, height);
	ctx.restore();
}

function renderAperture(
	ctx: OffscreenCanvasRenderingContext2D,
	leftCanvas: OffscreenCanvas,
	rightCanvas: OffscreenCanvas,
	progress: number,
	width: number,
	height: number,
	shape: IrisShape
): void {
	ctx.save();
	ctx.globalAlpha = 0.9 + 0.1 * progress;
	ctx.drawImage(rightCanvas, 0, 0, width, height);
	ctx.restore();

	ctx.save();
	const clipPath = new Path2D();
	clipPath.rect(0, 0, width, height);
	addAperturePath(clipPath, shape, width, height, progress);
	ctx.clip(clipPath, 'evenodd');
	ctx.globalAlpha = 1 - OUTGOING_DIM * progress;
	ctx.drawImage(leftCanvas, 0, 0, width, height);
	ctx.restore();
}

const irisRenderer: TransitionRenderer = {
	gpuTransitionId: 'iris',
	usesGpu: (properties) => irisShape(properties) === 'circle',
	renderCanvas(ctx, leftCanvas, rightCanvas, progress, _dir, canvas, properties) {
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
		const shape = irisShape(properties);
		if (shape === 'circle') renderCircle(ctx, leftCanvas, rightCanvas, p, w, h);
		else renderAperture(ctx, leftCanvas, rightCanvas, p, w, h, shape);
	}
};

const irisDef: TransitionDefinition = {
	id: 'iris',
	label: 'Iris',
	description: 'Aperture reveal in a circle, oval, polygon or other shape',
	category: 'iris',
	icon: 'Circle',
	hasDirection: false,
	supportedTimings: [...ALL_TIMINGS],
	defaultDuration: 30,
	minDuration: 10,
	maxDuration: 90,
	parameters: [
		{
			key: 'shape',
			label: 'Shape',
			type: 'select',
			defaultValue: 'circle',
			options: [...IRIS_SHAPE_OPTIONS],
			description: 'Aperture shape'
		},
		{
			key: 'edgeSoftness',
			label: 'Softness',
			type: 'number',
			defaultValue: 6,
			min: 0,
			max: 32,
			step: 0.5,
			unit: 'px',
			description: 'Iris edge feather',
			visibleWhen: { key: 'shape', value: 'circle' }
		}
	]
};

export function registerIrisTransitions(registry: TransitionRegistry): void {
	registry.register('iris', irisDef, irisRenderer);
}
