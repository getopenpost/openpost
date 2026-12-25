/**
 * Captures pointer movement and clicks during a screen recording ONLY when the
 * Capture Handle API proves the captured display surface is this very page.
 * In every other case (another tab, window, whole screen, or unsupported browser)
 * nothing is recorded here and picture analysis finds clicks afterward.
 */

import type { PointerButton, PointerSample, PointerTrack } from '../project/types.ts';
import { POINTER_BUDGET } from '../demo/cursor-import.ts';

export type PointerCaptureSource = 'self-tab' | 'none';

export interface CaptureHandleValue {
	origin?: string;
	handle?: string;
}

export interface CaptureHandleConfig {
	handle: string;
	exposeOrigin?: boolean;
	permittedOrigins: string[];
}

export interface CaptureHandleMediaDevices {
	setCaptureHandleConfig?: (config: CaptureHandleConfig) => void;
}

export interface CaptureHandleVideoTrack {
	readonly kind?: string;
	getCaptureHandle?: () => CaptureHandleValue | null | undefined;
}

export interface CaptureHandleStream {
	getVideoTracks(): readonly CaptureHandleVideoTrack[];
}

export interface PointerEventLike {
	clientX: number;
	clientY: number;
	button: number;
	target:
		| EventTarget
		| { closest?: (selector: string) => Element | { matched?: true } | null }
		| null;
}

export interface KeyEventLike {
	key: string;
	metaKey: boolean;
	ctrlKey: boolean;
	altKey: boolean;
}

export interface PointerCaptureWindow {
	readonly location?: { readonly origin?: string };
	readonly innerWidth: number;
	readonly innerHeight: number;
	getComputedStyle?: (element: Element) => { readonly cursor: string };
	addEventListener(
		type: 'pointermove' | 'pointerdown' | 'pointerup',
		listener: (event: PointerEventLike) => void,
		options?: AddEventListenerOptions | boolean
	): void;
	addEventListener(
		type: 'keydown',
		listener: (event: KeyEventLike) => void,
		options?: AddEventListenerOptions | boolean
	): void;
	removeEventListener(
		type: 'pointermove' | 'pointerdown' | 'pointerup',
		listener: (event: PointerEventLike) => void,
		options?: EventListenerOptions | boolean
	): void;
	removeEventListener(
		type: 'keydown',
		listener: (event: KeyEventLike) => void,
		options?: EventListenerOptions | boolean
	): void;
}

export interface PointerCaptureOptions {
	screenStream: CaptureHandleStream | null;
	expectedHandle: string | null | undefined;
	getStartTimeMs: () => number | null;
	/** Override window target for tests. */
	targetWindow?: PointerCaptureWindow;
}

const MIN_MOVE_INTERVAL_SECONDS = 1 / 60;
const MIN_MOVE_DELTA = 1 / 1920;
const MAX_SAMPLES = 120_000;
const MAX_BUTTONS = 30_000;
const SOFT_BUDGET_BYTES = Math.floor(POINTER_BUDGET * 0.9);
const ESTIMATED_SAMPLE_BYTES = 48;
/** Drop clicks in the final 0.35 s right as Stop is pressed so Stop never zooms. */
const STOP_CLICK_TRIM_SECONDS = 0.35;

const streamExpectedHandles = new WeakMap<CaptureHandleStream, string>();

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

function clampUnit(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function readCaptureHandle(stream: CaptureHandleStream | null): CaptureHandleValue | null {
	const track = stream?.getVideoTracks()[0];
	if (!track || !track.getCaptureHandle) return null;
	try {
		return track.getCaptureHandle() ?? null;
	} catch {
		return null;
	}
}

function defaultMediaDevices(): CaptureHandleMediaDevices | undefined {
	const nav = 'navigator' in globalThis ? globalThis.navigator : undefined;
	// SAFETY: setCaptureHandleConfig is a standard W3C Capture Handle method not yet in all lib.dom versions.
	return nav?.mediaDevices as (MediaDevices & CaptureHandleMediaDevices) | undefined;
}

function defaultWindow(): PointerCaptureWindow | undefined {
	return 'window' in globalThis ? globalThis.window : undefined;
}

/**
 * Configures a fresh random Capture Handle on this page before calling getDisplayMedia,
 * so the returned screen track can prove whether the person chose this very tab.
 */
export function configurePageCaptureHandle(
	mediaDevices?: CaptureHandleMediaDevices | null,
	origin?: string
): string | null {
	const devices = mediaDevices ?? defaultMediaDevices();
	if (!devices?.setCaptureHandleConfig) return null;
	const resolvedOrigin = origin ?? defaultWindow()?.location?.origin ?? '';
	if (!resolvedOrigin) return null;
	const handle = `openpost-rec-${crypto.randomUUID()}`;
	try {
		devices.setCaptureHandleConfig({
			handle,
			exposeOrigin: true,
			permittedOrigins: [resolvedOrigin]
		});
		return handle;
	} catch {
		return null;
	}
}

export function rememberScreenStreamHandle(
	stream: CaptureHandleStream | null,
	handle: string | null | undefined
): void {
	if (stream && handle) streamExpectedHandles.set(stream, handle);
}

export function expectedCaptureHandleForStream(stream: CaptureHandleStream | null): string | null {
	return stream ? (streamExpectedHandles.get(stream) ?? null) : null;
}

/**
 * True ONLY when the captured video track exposes the exact random Capture Handle
 * configured for this recording on this page's origin.
 */
export function isCapturingCurrentPage(
	stream: CaptureHandleStream | null,
	expectedHandle: string | null | undefined,
	expectedOrigin?: string
): boolean {
	if (!stream || !expectedHandle) return false;
	const actual = readCaptureHandle(stream);
	if (!actual || !actual.handle || actual.handle !== expectedHandle) return false;
	const origin = expectedOrigin ?? defaultWindow()?.location?.origin ?? '';
	if (origin && actual.origin && actual.origin !== origin) return false;
	return true;
}

/** Reports whether this stream is proven via Capture Handle to be this very page. */
export function detectPointerCaptureCapability(
	stream: CaptureHandleStream | null,
	expectedHandle: string | null | undefined,
	expectedOrigin?: string
): PointerCaptureSource {
	return isCapturingCurrentPage(stream, expectedHandle, expectedOrigin) ? 'self-tab' : 'none';
}

function isRecorderControlTarget(target: PointerEventLike['target']): boolean {
	if (!target || !('closest' in target) || !target.closest) return false;
	return target.closest('[data-recorder-control]') !== null;
}

function glyphFromTarget(
	target: PointerEventLike['target'],
	win: PointerCaptureWindow
): PointerSample['glyph'] {
	if (!('Element' in globalThis) || !(target instanceof globalThis.Element)) return undefined;
	if (
		target instanceof HTMLInputElement ||
		target instanceof HTMLTextAreaElement ||
		(target instanceof HTMLElement && target.isContentEditable)
	) {
		return 'text';
	}
	try {
		const cursor = win.getComputedStyle?.(target).cursor;
		if (cursor === 'text' || cursor === 'vertical-text') return 'text';
		if (cursor === 'pointer' || cursor === 'grab' || cursor === 'grabbing') return 'hand';
	} catch {
		// Ignore detached or cross-realm elements.
	}
	return undefined;
}

export interface PointerCaptureSession {
	readonly source: PointerCaptureSource;
	readonly sampleCount: number;
	readonly clickCount: number;
	stop(stopTimeMs?: number): PointerTrack | undefined;
}

export function startPointerCapture(options: PointerCaptureOptions): PointerCaptureSession {
	const win = options.targetWindow ?? defaultWindow();
	const source = detectPointerCaptureCapability(
		options.screenStream,
		options.expectedHandle,
		win?.location?.origin
	);

	const samples: PointerSample[] = [];
	const buttons: PointerButton[] = [];
	let estimatedBytes = 64;
	let stopped = false;
	let typingUntilMs = 0;

	function resolveTime(timestampMs = performance.now()): number | null {
		const startMs = options.getStartTimeMs();
		if (startMs === null || !Number.isFinite(startMs)) return null;
		const elapsed = (timestampMs - startMs) / 1000;
		return elapsed >= 0 ? round4(elapsed) : null;
	}

	function normalize(value: number, size: number): number {
		return size > 0 ? round4(clampUnit(value / size)) : 0;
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

	const cleanups: Array<() => void> = [];

	if (win && source === 'self-tab') {
		const recordDomPointer = (kind: 'move' | 'down' | 'up') => (event: PointerEventLike) => {
			if (stopped || win.innerWidth <= 0 || win.innerHeight <= 0) return;
			if (kind !== 'move' && isRecorderControlTarget(event.target)) return;
			const time = resolveTime();
			if (time === null) return;
			const x = normalize(event.clientX, win.innerWidth);
			const y = normalize(event.clientY, win.innerHeight);
			const glyph =
				glyphFromTarget(event.target, win) ??
				(performance.now() < typingUntilMs ? 'text' : undefined);
			const sample: PointerSample = { time, x, y, ...(glyph ? { glyph } : undefined) };
			pushSample(sample);
			if (kind !== 'move') {
				pushButton({
					...sample,
					down: kind === 'down',
					button: Math.max(0, Math.min(31, event.button))
				});
			}
		};
		const onMove = recordDomPointer('move');
		const onDown = recordDomPointer('down');
		const onUp = recordDomPointer('up');
		const onKeyDown = (event: KeyEventLike) => {
			if (stopped || event.metaKey || event.ctrlKey || event.altKey) return;
			if (event.key.length !== 1 && event.key !== 'Backspace' && event.key !== 'Enter') return;
			typingUntilMs = performance.now() + 1200;
			const last = samples[samples.length - 1];
			const time = resolveTime();
			if (last && time !== null) {
				pushSample({ time, x: last.x, y: last.y, glyph: 'text' });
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

	return {
		get source() {
			return source;
		},
		get sampleCount() {
			return samples.length;
		},
		get clickCount() {
			return buttons.filter((entry) => entry.down && entry.button === 0).length;
		},
		stop(stopTimeMs = performance.now()) {
			if (stopped) return undefined;
			stopped = true;
			for (const cleanup of cleanups) cleanup();
			cleanups.length = 0;
			if (source !== 'self-tab') return undefined;
			const stopSeconds = resolveTime(stopTimeMs);
			const keptButtons =
				stopSeconds === null
					? buttons
					: buttons.filter((entry) => entry.time < stopSeconds - STOP_CLICK_TRIM_SECONDS);
			if (samples.length === 0 && keptButtons.length === 0) return undefined;
			samples.sort((a, b) => a.time - b.time);
			keptButtons.sort((a, b) => a.time - b.time);
			return {
				id: crypto.randomUUID(),
				samples,
				buttons: keptButtons
			};
		}
	};
}
