/**
 * Captures pointer movement and primary/secondary clicks during a screen recording
 * whenever the browser can observe them (a tab recording of this page, or events
 * forwarded from an OpenPost browser extension / external pointer bridge).
 */

import { z } from 'zod';
import type { PointerButton, PointerSample, PointerTrack } from '../project/types.ts';
import { POINTER_BUDGET } from '../demo/cursor-import.ts';

export type PointerCaptureSource = 'tab' | 'extension' | 'none';

export interface IncomingPointerEvent {
	kind: 'move' | 'down' | 'up';
	/** Normalized [0, 1] or viewport pixels if width/height are supplied. */
	x: number;
	y: number;
	/** Monotonic timestamp in ms (defaults to performance.now()). */
	timestampMs?: number;
	/** Elapsed seconds from recording start (takes precedence over timestampMs). */
	timeSeconds?: number;
	button?: number;
	glyph?: PointerSample['glyph'];
	width?: number;
	height?: number;
}

export type PointerEventEmitter = (event: IncomingPointerEvent) => void;

export interface PointerCaptureOptions {
	screenStream: MediaStream | null;
	getStartTimeMs: () => number | null;
	/** Capture DOM pointer events on this window when recording a browser tab. */
	captureTabEvents?: boolean;
	/** Listen for browser-extension bridge events on window. */
	listenExtensionBridge?: boolean;
	/** Optional custom event producer (tests or external bridges). */
	pointerSource?: (emit: PointerEventEmitter) => (() => void) | void;
	/** Override window target for tests. */
	targetWindow?: Window;
}

export const EXTENSION_POINTER_MESSAGE_TYPE = 'openpost:recorder-pointer';
const MIN_MOVE_INTERVAL_SECONDS = 1 / 60;
const MIN_MOVE_DELTA = 1 / 1920;
const MAX_SAMPLES = 120_000;
const MAX_BUTTONS = 30_000;
const SOFT_BUDGET_BYTES = Math.floor(POINTER_BUDGET * 0.9);
const ESTIMATED_SAMPLE_BYTES = 48;

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

function clampUnit(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function resolveDisplaySurface(stream: MediaStream | null): string | undefined {
	const track = stream?.getVideoTracks()[0];
	if (!track || typeof track.getSettings !== 'function') return undefined;
	try {
		// SAFETY: displaySurface is a standard DisplayMediaStreamTrack setting not yet in all lib.dom versions.
		const settings = track.getSettings() as MediaTrackSettings & { displaySurface?: string };
		return settings.displaySurface;
	} catch {
		return undefined;
	}
}

/** Reports whether the browser can directly observe pointer/click events for this stream. */
export function detectPointerCaptureCapability(stream: MediaStream | null): PointerCaptureSource {
	return resolveDisplaySurface(stream) === 'browser' ? 'tab' : 'none';
}

function glyphFromTarget(target: EventTarget | null, win: Window): PointerSample['glyph'] {
	if (!(target instanceof Element)) return undefined;
	if (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	) {
		return 'text';
	}
	try {
		const cursor = win.getComputedStyle(target).cursor;
		if (cursor === 'text' || cursor === 'vertical-text') return 'text';
		if (cursor === 'pointer' || cursor === 'grab' || cursor === 'grabbing') return 'hand';
	} catch {
		// Ignore detached or cross-realm elements.
	}
	return undefined;
}

const bridgeEventSchema = z.object({
	kind: z.enum(['move', 'down', 'up']),
	x: z.number().finite(),
	y: z.number().finite(),
	glyph: z.enum(['arrow', 'hand', 'text']).optional(),
	button: z.number().int().min(0).max(31).optional(),
	width: z.number().positive().optional(),
	height: z.number().positive().optional(),
	timestampMs: z.number().finite().optional(),
	timeSeconds: z.number().finite().optional()
});

const bridgePayloadSchema = z.union([
	bridgeEventSchema.extend({ type: z.literal(EXTENSION_POINTER_MESSAGE_TYPE) }),
	z.object({
		type: z.literal(EXTENSION_POINTER_MESSAGE_TYPE),
		events: z.array(bridgeEventSchema).max(10_000)
	})
]);

export interface PointerCaptureSession {
	readonly source: PointerCaptureSource;
	readonly sampleCount: number;
	readonly clickCount: number;
	emit: PointerEventEmitter;
	stop(): PointerTrack | undefined;
}

export function startPointerCapture(options: PointerCaptureOptions): PointerCaptureSession {
	const win = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
	const detected = detectPointerCaptureCapability(options.screenStream);
	const captureTab = options.captureTabEvents ?? detected === 'tab';
	const listenBridge = options.listenExtensionBridge ?? true;

	const samples: PointerSample[] = [];
	const buttons: PointerButton[] = [];
	let estimatedBytes = 64;
	let stopped = false;
	let activeSource: PointerCaptureSource = captureTab ? 'tab' : 'none';
	let lastGlyph: PointerSample['glyph'] | undefined;
	let typingUntilMs = 0;

	function resolveTime(event: IncomingPointerEvent): number | null {
		if (event.timeSeconds !== undefined) {
			return event.timeSeconds >= 0 ? round4(event.timeSeconds) : null;
		}
		const startMs = options.getStartTimeMs();
		if (startMs === null || !Number.isFinite(startMs)) return null;
		const nowMs = event.timestampMs ?? performance.now();
		const elapsed = (nowMs - startMs) / 1000;
		return elapsed >= 0 ? round4(elapsed) : null;
	}

	function normalize(value: number, size: number | undefined): number {
		if (size && size > 0) return round4(clampUnit(value / size));
		return round4(clampUnit(value));
	}

	function pushSample(sample: PointerSample): void {
		if (samples.length >= MAX_SAMPLES || estimatedBytes >= SOFT_BUDGET_BYTES) return;
		const prev = samples[samples.length - 1];
		if (prev && prev.time === sample.time) {
			samples[samples.length - 1] = sample;
			return;
		}
		if (prev && sample.glyph === prev.glyph) {
			if (sample.time - prev.time < MIN_MOVE_INTERVAL_SECONDS - 1e-8) return;
			const prev2 = samples[samples.length - 2];
			if (
				prev2 &&
				prev2.glyph === prev.glyph &&
				Math.abs(prev.x - prev2.x) < MIN_MOVE_DELTA &&
				Math.abs(prev.y - prev2.y) < MIN_MOVE_DELTA &&
				Math.abs(sample.x - prev.x) < MIN_MOVE_DELTA &&
				Math.abs(sample.y - prev.y) < MIN_MOVE_DELTA
			) {
				samples[samples.length - 1] = sample;
				return;
			}
		}
		samples.push(sample);
		estimatedBytes += ESTIMATED_SAMPLE_BYTES;
	}

	function pushButton(entry: PointerButton): void {
		if (buttons.length >= MAX_BUTTONS || estimatedBytes >= SOFT_BUDGET_BYTES) return;
		buttons.push(entry);
		estimatedBytes += ESTIMATED_SAMPLE_BYTES + 16;
	}

	function emit(event: IncomingPointerEvent): void {
		if (stopped) return;
		const time = resolveTime(event);
		if (time === null) return;
		const x = normalize(event.x, event.width);
		const y = normalize(event.y, event.height);
		const glyph = event.glyph ?? (performance.now() < typingUntilMs ? 'text' : undefined);
		const sample: PointerSample = { time, x, y, ...(glyph ? { glyph } : undefined) };
		if (event.kind === 'move') {
			pushSample(sample);
			return;
		}
		pushSample(sample);
		pushButton({
			...sample,
			down: event.kind === 'down',
			button: Math.max(0, Math.min(31, event.button ?? 0))
		});
	}

	const cleanups: Array<() => void> = [];

	if (win && captureTab) {
		const recordDomPointer = (kind: 'move' | 'down' | 'up') => (event: PointerEvent) => {
			if (win.innerWidth <= 0 || win.innerHeight <= 0) return;
			const glyph = glyphFromTarget(event.target, win);
			lastGlyph = glyph;
			emit({
				kind,
				x: event.clientX,
				y: event.clientY,
				width: win.innerWidth,
				height: win.innerHeight,
				button: event.button,
				glyph
			});
		};
		const onMove = recordDomPointer('move');
		const onDown = recordDomPointer('down');
		const onUp = recordDomPointer('up');
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			if (event.key.length !== 1 && event.key !== 'Backspace' && event.key !== 'Enter') return;
			typingUntilMs = performance.now() + 1200;
			const last = samples[samples.length - 1];
			if (last) {
				emit({
					kind: 'move',
					x: last.x,
					y: last.y,
					glyph: lastGlyph === 'text' ? 'text' : 'text'
				});
			}
		};
		win.addEventListener('pointermove', onMove, { capture: true, passive: true });
		win.addEventListener('pointerdown', onDown, { capture: true, passive: true });
		win.addEventListener('pointerup', onUp, { capture: true, passive: true });
		win.addEventListener('keydown', onKeyDown, { capture: true, passive: true });
		cleanups.push(() => {
			win.removeEventListener('pointermove', onMove, { capture: true });
			win.removeEventListener('pointerdown', onDown, { capture: true });
			win.removeEventListener('pointerup', onUp, { capture: true });
			win.removeEventListener('keydown', onKeyDown, { capture: true });
		});
	}

	if (win && listenBridge) {
		const acceptBridgeEvents = (events: readonly IncomingPointerEvent[]) => {
			if (events.length === 0) return;
			for (const entry of events) emit(entry);
			if (activeSource === 'none') activeSource = 'extension';
		};
		const onMessage = (event: MessageEvent) => {
			if (event.source !== win) return;
			const parsed = bridgePayloadSchema.safeParse(event.data);
			if (!parsed.success) return;
			acceptBridgeEvents('events' in parsed.data ? parsed.data.events : [parsed.data]);
		};
		const onCustom = (event: Event) => {
			if (!(event instanceof CustomEvent)) return;
			const parsed = bridgePayloadSchema.safeParse(event.detail);
			if (!parsed.success) return;
			acceptBridgeEvents('events' in parsed.data ? parsed.data.events : [parsed.data]);
		};
		win.addEventListener('message', onMessage);
		win.addEventListener(EXTENSION_POINTER_MESSAGE_TYPE, onCustom);
		cleanups.push(() => {
			win.removeEventListener('message', onMessage);
			win.removeEventListener(EXTENSION_POINTER_MESSAGE_TYPE, onCustom);
		});
	}

	if (options.pointerSource) {
		const detach = options.pointerSource((event) => {
			if (activeSource === 'none') activeSource = 'extension';
			emit(event);
		});
		if (detach) cleanups.push(detach);
	}

	return {
		get source() {
			return activeSource;
		},
		get sampleCount() {
			return samples.length;
		},
		get clickCount() {
			return buttons.filter((entry) => entry.down && entry.button === 0).length;
		},
		emit,
		stop() {
			if (stopped) return undefined;
			stopped = true;
			for (const cleanup of cleanups) cleanup();
			cleanups.length = 0;
			if (samples.length === 0 && buttons.length === 0) return undefined;
			samples.sort((a, b) => a.time - b.time);
			buttons.sort((a, b) => a.time - b.time);
			return {
				id: crypto.randomUUID(),
				samples,
				buttons
			};
		}
	};
}
