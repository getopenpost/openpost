/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-known-value-widening, anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- Allow-everything canonical fingerprinting intentionally traverses arbitrary object fields so unknown future properties automatically invalidate cached pieces. */
/**
 * Allow-everything fingerprinting for video pieces and encoded audio mixes.
 *
 * Every unknown field on any project, timeline, track, item, transition, effect, composition,
 * definition, font, media, or encoder settings object is included by default so adding a new
 * rendering feature can never silently serve a stale cached piece. Only the small, explicit
 * denylists exported below are omitted.
 *
 * Pieces are normalized relative to their own start frame (`origin = startFrame + segment.firstFrame`)
 * so inserting or deleting clips earlier on the timeline preserves later piece keys. Items and
 * effects whose output depends on absolute sequence time (shader backgrounds with non-zero speed,
 * time-based GPU effects, custom definitions using `time`, imported non-transcript subtitle cues,
 * or unknown effects) carry their exact absolute timing in the key.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getGpuEffect, getGpuEffectDefaultParams } from '../../effects/gpu/registry';
import {
	definitionHasCode,
	definitionReference,
	isDefinitionReference,
	type CustomDefinition
} from '../../definitions/types';
import type {
	Project,
	SubComposition,
	TimelineItem,
	TimelineTrack,
	TimelineTransition
} from '../../project/types';
import { captionTimelineOffset } from '../../transcript/caption-source-mapping';
import { prepareTransitionBlends } from '../../media/render-plan';
import { buildShapeMaskTrackIndex, type ShapeMaskTrackIndex } from '../../shapes/masks';
import type { AudioEncodeJob } from '../../media/export-audio';
import {
	KEY_FRAME_SECONDS,
	type VideoSegment,
	type VideoSegmentSettings
} from '../../media/render-segments';
import type { RenderQuality } from '../render-bitrate';
import type { TextFontFace } from '../../typography/text-fonts.svelte';
import { RENDER_AHEAD_APP_VERSION, RENDER_AHEAD_VERSION } from './version';

/** Top-level Project fields that cannot change rendered pixels or bytes. */
export const IGNORED_PROJECT_FIELDS: ReadonlySet<string> = new Set([
	'id',
	'name',
	'description',
	'createdAt',
	'updatedAt',
	'duration',
	'thumbnailId',
	'snapCutsToKeyframes',
	'quickTrim',
	'animationPresets',
	'review',
	'rootFolderHandle',
	'rootFolderName',
	'timeline'
]);

/** ProjectTimeline fields that are editor view/UI state or audio-bus-only (audio keys them separately). */
export const IGNORED_VIDEO_TIMELINE_FIELDS: ReadonlySet<string> = new Set([
	'currentFrame',
	'zoomLevel',
	'scrollPosition',
	'inPoint',
	'outPoint',
	'markers',
	'topLevelSequenceIds',
	'tracks',
	'items',
	'transitions',
	'compositions',
	'pointerTracks',
	'masterVolumeDb',
	'masterMuted',
	'busAudioEq'
]);

/** Track fields that cannot change video pixels. */
export const IGNORED_VIDEO_TRACK_FIELDS: ReadonlySet<string> = new Set([
	'id',
	'name',
	'height',
	'locked',
	'syncLock',
	'isCollapsed',
	'color',
	'volume',
	'audioEq',
	'parentTrackId'
]);

/** Audio-only TimelineItem fields that cannot change video pixels (all are hashed in audio keys). */
export const AUDIO_ONLY_ITEM_FIELDS: ReadonlySet<string> = new Set([
	'audioDetached',
	'volume',
	'audioFadeOffsets',
	'audioFadeIn',
	'audioFadeOut',
	'audioFadeInCurve',
	'audioFadeOutCurve',
	'audioFadeInCurveX',
	'audioFadeOutCurveX',
	'audioDucking',
	'audioEnhanceVoice',
	'audioLoudness',
	'audioEffects',
	'audioStreamIndex',
	'audioPitchSemitones',
	'audioPitchCents',
	'audioNoiseReductionEnabled',
	'audioNoiseReductionAmount',
	'audioEqEnabled',
	'audioEqOutputGainDb',
	'audioEqBand1Enabled',
	'audioEqBand1Type',
	'audioEqBand1FrequencyHz',
	'audioEqBand1GainDb',
	'audioEqBand1Q',
	'audioEqBand1SlopeDbPerOct',
	'audioEqLowCutEnabled',
	'audioEqLowCutFrequencyHz',
	'audioEqLowCutSlopeDbPerOct',
	'audioEqLowEnabled',
	'audioEqLowType',
	'audioEqLowGainDb',
	'audioEqLowFrequencyHz',
	'audioEqLowQ',
	'audioEqLowMidEnabled',
	'audioEqLowMidType',
	'audioEqLowMidGainDb',
	'audioEqLowMidFrequencyHz',
	'audioEqLowMidQ',
	'audioEqMidGainDb',
	'audioEqHighMidEnabled',
	'audioEqHighMidType',
	'audioEqHighMidGainDb',
	'audioEqHighMidFrequencyHz',
	'audioEqHighMidQ',
	'audioEqHighEnabled',
	'audioEqHighType',
	'audioEqHighGainDb',
	'audioEqHighFrequencyHz',
	'audioEqHighQ',
	'audioEqBand6Enabled',
	'audioEqBand6Type',
	'audioEqBand6FrequencyHz',
	'audioEqBand6GainDb',
	'audioEqBand6Q',
	'audioEqBand6SlopeDbPerOct',
	'audioEqHighCutEnabled',
	'audioEqHighCutFrequencyHz',
	'audioEqHighCutSlopeDbPerOct'
]);

/** Visual TimelineItem fields that cannot affect rendered pixels. */
export const IGNORED_VIDEO_ITEM_FIELDS: ReadonlySet<string> = new Set([
	'id',
	'label',
	'originId',
	'linkedGroupId',
	'textLayoutDrafts',
	...AUDIO_ONLY_ITEM_FIELDS
]);

/** Transition fields that cannot affect rendered pixels. */
export const IGNORED_TRANSITION_FIELDS: ReadonlySet<string> = new Set(['id']);

/** MediaMetadata fields that are non-serializable handles or expiring display URLs. */
export const IGNORED_MEDIA_FIELDS: ReadonlySet<string> = new Set([
	'fileHandle',
	'remoteUrl',
	'remoteThumbnailUrl',
	'offlineUrl',
	'thumbnailId',
	'recordedAt',
	'attribution'
]);

/** Keyframe/effect/cue IDs that are internal editor identifiers only. */
export const IGNORED_KEYFRAME_TRACK_FIELDS: ReadonlySet<string> = new Set(['ids', 'sources']);
export const IGNORED_VECTOR_KEYFRAME_FIELDS: ReadonlySet<string> = new Set(['id', 'source']);
export const IGNORED_MOTION_LAYER_FIELDS: ReadonlySet<string> = new Set([
	'id',
	'name',
	'source',
	'sourcePresetId'
]);
export const IGNORED_COMPOSITION_FIELDS: ReadonlySet<string> = new Set([
	'id',
	'name',
	'markers',
	'inPoint',
	'outPoint',
	'items',
	'tracks',
	'transitions',
	'pointerTracks',
	'compositionControls',
	'masterVolumeDb',
	'masterMuted',
	'busAudioEq'
]);

export interface PieceFingerprintEnvironment {
	quality: RenderQuality;
	/** Colour/input handling path: planar in-memory BT.709 limited vs canvas/GPU. */
	colorHandling: 'memory-bt709-limited' | 'canvas-gpu';
	/** Whether the browser uses hardware-accelerated encoding for this export. */
	hardware: boolean;
	/** Explicit encoder mode/profile identity so HW and SW or differing rate controls never mix. */
	encoderProfile?: string;
	/** Live encoder stream configuration key (from describeEncoder) when known. */
	encoderConfigKey?: string;
	/** Page font faces passed to workers (`pageFontFaces()`). */
	fonts?: readonly TextFontFace[];
	/** Joined stream description bytes when splicing is active for this export. */
	joinDescription?: Uint8Array | null;
	/** Optional renderer version override for tests. */
	rendererVersion?: number;
	/** Optional SvelteKit app build version override for tests. */
	appVersion?: string;
}

export interface VideoFingerprintContext {
	project: Project;
	burnSubtitles: boolean;
	definitionsByReference: ReadonlyMap<string, CustomDefinition>;
	compositionsById: ReadonlyMap<string, SubComposition>;
	compositionKeyById: ReadonlyMap<string, string>;
	mediaById: ReadonlyMap<string, MediaMetadata>;
	normalizedMediaById: Map<string, Record<string, unknown>>;
	trackById: ReadonlyMap<string, TimelineTrack>;
	sortedTracks: readonly TimelineTrack[];
	maskTrackIndex: ShapeMaskTrackIndex;
	itemsById: ReadonlyMap<string, TimelineItem>;
	/** Place in the document, which decides who is on top among items of one track. */
	positionById: ReadonlyMap<string, number>;
	timedVisualItems: readonly TimelineItem[];
	timedVisualPrefixMaxEnd: readonly number[];
	sequenceColorGradeItems: readonly TimelineItem[];
	itemsByOriginGroup: ReadonlyMap<string, readonly TimelineItem[]>;
	preparedTransitions: ReturnType<typeof prepareTransitionBlends>;
	transitionPrefixMaxEnd: readonly number[];
	pointerTrackById: ReadonlyMap<string, { id: string; samples: unknown[]; buttons: unknown[] }>;
	timelineExtras: Record<string, unknown>;
	projectRest: Record<string, unknown>;
}

export interface VideoPieceFingerprintInput {
	project: Project;
	media: readonly MediaMetadata[];
	settings: VideoSegmentSettings;
	segment: VideoSegment;
	environment: PieceFingerprintEnvironment;
	/** Optional precomputed pass context (reuses transition windows and sorted item index across segments). */
	context?: VideoFingerprintContext;
	/** Optional precomputed font descriptor (avoids re-sorting per segment). */
	fontsDescriptor?: readonly unknown[];
}

export interface AudioFingerprintInput {
	job: AudioEncodeJob;
	media: readonly MediaMetadata[];
	rendererVersion?: number;
	appVersion?: string;
}

function toHex(bytes: Uint8Array): string {
	let out = '';
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i]!.toString(16).padStart(2, '0');
	}
	return out;
}

/** Pure-TS SHA-256 fallback for environments where `crypto.subtle` is absent (e.g. plain HTTP). */
const SHA256_K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function sha256Fallback(data: Uint8Array): string {
	const len = data.length;
	const paddedLen = Math.ceil((len + 9) / 64) * 64;
	const buf = new Uint8Array(paddedLen);
	buf.set(data);
	buf[len] = 0x80;
	const view = new DataView(buf.buffer);
	const bitLenHi = Math.floor(len / 0x20000000);
	const bitLenLo = (len << 3) >>> 0;
	view.setUint32(paddedLen - 8, bitLenHi, false);
	view.setUint32(paddedLen - 4, bitLenLo, false);

	let h0 = 0x6a09e667;
	let h1 = 0xbb67ae85;
	let h2 = 0x3c6ef372;
	let h3 = 0xa54ff53a;
	let h4 = 0x510e527f;
	let h5 = 0x9b05688c;
	let h6 = 0x1f83d9ab;
	let h7 = 0x5be0cd19;
	const w = new Uint32Array(64);

	for (let offset = 0; offset < paddedLen; offset += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
		for (let i = 16; i < 64; i++) {
			const x = w[i - 15]!;
			const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
			const y = w[i - 2]!;
			const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
			w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
		}
		let a = h0;
		let b = h1;
		let c = h2;
		let d = h3;
		let e = h4;
		let f = h5;
		let g = h6;
		let h = h7;
		for (let i = 0; i < 64; i++) {
			const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
			const ch = (e & f) ^ (~e & g);
			const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
			const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
			const maj = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (s0 + maj) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}
		h0 = (h0 + a) >>> 0;
		h1 = (h1 + b) >>> 0;
		h2 = (h2 + c) >>> 0;
		h3 = (h3 + d) >>> 0;
		h4 = (h4 + e) >>> 0;
		h5 = (h5 + f) >>> 0;
		h6 = (h6 + g) >>> 0;
		h7 = (h7 + h) >>> 0;
	}
	const out = new Uint8Array(32);
	const outView = new DataView(out.buffer);
	outView.setUint32(0, h0, false);
	outView.setUint32(4, h1, false);
	outView.setUint32(8, h2, false);
	outView.setUint32(12, h3, false);
	outView.setUint32(16, h4, false);
	outView.setUint32(20, h5, false);
	outView.setUint32(24, h6, false);
	outView.setUint32(28, h7, false);
	return toHex(out);
}

const textEncoder = new TextEncoder();

export async function sha256Hex(payload: string): Promise<string> {
	const bytes = textEncoder.encode(payload);
	if (globalThis.crypto?.subtle) {
		const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
		return toHex(new Uint8Array(digest));
	}
	return sha256Fallback(bytes);
}

/** Deterministic canonical JSON serialization that sorts object keys and handles typed arrays. */
export function canonicalJson(value: unknown): string {
	if (value === null) return 'null';
	const kind = typeof value;
	if (kind === 'boolean') return value ? 'true' : 'false';
	if (kind === 'number') {
		const n = value as number;
		if (Object.is(n, -0)) return '0';
		if (Number.isFinite(n)) return JSON.stringify(n);
		return Number.isNaN(n) ? '"__NaN__"' : n > 0 ? '"__Inf__"' : '"__-Inf__"';
	}
	if (kind === 'string') return JSON.stringify(value);
	if (kind === 'bigint') return JSON.stringify(`__bigint__:${String(value)}`);
	if (kind === 'undefined' || kind === 'function' || kind === 'symbol') return 'null';
	if (Array.isArray(value)) {
		let out = '[';
		for (let i = 0; i < value.length; i++) {
			if (i > 0) out += ',';
			out += canonicalJson(value[i]);
		}
		return `${out}]`;
	}
	if (ArrayBuffer.isView(value)) {
		const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
		return JSON.stringify(`__bytes__:${toHex(bytes)}`);
	}
	if (value instanceof ArrayBuffer) {
		return JSON.stringify(`__bytes__:${toHex(new Uint8Array(value))}`);
	}
	if (value instanceof Map) {
		const entries = [...value.entries()]
			.map(([k, v]) => [canonicalJson(k), canonicalJson(v)] as const)
			.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
		return `{"__map__":[${entries.map(([k, v]) => `[${k},${v}]`).join(',')}]}`;
	}
	if (value instanceof Set) {
		const items = [...value.values()].map((v) => canonicalJson(v)).sort();
		return `{"__set__":[${items.join(',')}]}`;
	}
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	let out = '{';
	let first = true;
	for (const key of keys) {
		const entry = record[key];
		if (entry === undefined || typeof entry === 'function' || typeof entry === 'symbol') continue;
		if (!first) out += ',';
		first = false;
		out += `${JSON.stringify(key)}:${canonicalJson(entry)}`;
	}
	return `${out}}`;
}

function copyAllExcept(
	obj: Record<string, unknown>,
	ignored: ReadonlySet<string>,
	overrides?: Record<string, unknown>
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(obj)) {
		if (ignored.has(key)) continue;
		const val = obj[key];
		if (val !== undefined) out[key] = val;
	}
	if (overrides) {
		for (const key of Object.keys(overrides)) {
			const val = overrides[key];
			if (val === undefined) delete out[key];
			else out[key] = val;
		}
	}
	return out;
}

const effectTimeDependenceCache = new Map<string, boolean>();

/** Whether a custom shader mentions `time`. A definition that is missing counts as if it does. */
function definitionReadsTime(definition: CustomDefinition | undefined): boolean {
	if (!definition) return true;
	return definitionHasCode(definition) && /\btime\b/.test(definition.source);
}

/**
 * Determine whether an effect reads absolute sequence time (`time = frame / fps`). Unknown effects
 * and custom definitions referencing `time` are conservatively treated as time-dependent.
 */
function effectUsesAbsoluteTime(
	effect: {
		effectId: string;
		enabled?: boolean;
		params?: Record<string, unknown>;
	},
	definitionsByReference: ReadonlyMap<string, CustomDefinition>
): boolean {
	if (effect.enabled === false) return false;
	const { effectId } = effect;
	if (isDefinitionReference(effectId)) {
		return definitionReadsTime(definitionsByReference.get(effectId));
	}
	const def = getGpuEffect(effectId);
	if (!def) return true; // Unknown future effect: allow-everything default assumes time-dependent.
	if ('paperShader' in def && def.paperShader) {
		const speed = effect.params?.speed;
		return typeof speed === 'number' ? speed !== 0 : true;
	}
	if ('moves' in def && def.moves) return true;
	const cached = effectTimeDependenceCache.get(effectId);
	if (cached !== undefined) return cached;
	let depends = false;
	if ('uniformValues' in def && typeof def.uniformValues === 'function') {
		const defaults = getGpuEffectDefaultParams(effectId);
		const u0 = def.uniformValues(defaults, 100, 100, 0);
		const u1 = def.uniformValues(defaults, 100, 100, 1.2345);
		depends = canonicalJson(u0) !== canonicalJson(u1);
	} else if ('passes' in def && Array.isArray(def.passes)) {
		const defaults = getGpuEffectDefaultParams(effectId);
		for (const pass of def.passes) {
			if (typeof pass.uniformValues === 'function') {
				const u0 = pass.uniformValues(defaults, 100, 100, 0);
				const u1 = pass.uniformValues(defaults, 100, 100, 1.2345);
				if (canonicalJson(u0) !== canonicalJson(u1)) {
					depends = true;
					break;
				}
			}
		}
	}
	effectTimeDependenceCache.set(effectId, depends);
	return depends;
}

function transitionUsesAbsoluteTime(
	transition: TimelineTransition,
	definitionsByReference: ReadonlyMap<string, CustomDefinition>
): boolean {
	const pres = transition.presentation;
	if (!pres || !isDefinitionReference(pres)) return false;
	return definitionReadsTime(definitionsByReference.get(pres));
}

/**
 * Deterministic font snapshot of the exact faces passed to render workers (`pageFontFaces()`).
 * Unrelated UI fonts loaded in `document.fonts` are intentionally ignored so opening dialogs or
 * font pickers never invalidates prepared pieces.
 */
export function stableFontsDescriptor(explicitFonts?: readonly TextFontFace[]): string[] {
	if (!explicitFonts || explicitFonts.length === 0) return [];
	return [...explicitFonts].map((face) => canonicalJson(face)).sort();
}

function normalizeKeyframeTrack(track: unknown): unknown {
	if (!track || typeof track !== 'object') return track;
	return copyAllExcept(track as Record<string, unknown>, IGNORED_KEYFRAME_TRACK_FIELDS);
}

function normalizeVectorKeyframes(value: unknown): unknown {
	if (!value || typeof value !== 'object') return value;
	const out: Record<string, unknown> = {};
	for (const [prop, list] of Object.entries(value as Record<string, unknown>)) {
		if (!Array.isArray(list)) {
			out[prop] = list;
			continue;
		}
		out[prop] = list.map((kf) =>
			kf && typeof kf === 'object'
				? copyAllExcept(kf as Record<string, unknown>, IGNORED_VECTOR_KEYFRAME_FIELDS)
				: kf
		);
	}
	return out;
}

function normalizeMotionLayers(value: unknown): unknown {
	if (!Array.isArray(value)) return value;
	return value.map((layer) => {
		if (!layer || typeof layer !== 'object') return layer;
		const rec = layer as Record<string, unknown>;
		const tracks = Array.isArray(rec.tracks)
			? rec.tracks.map((tr) => {
					if (!tr || typeof tr !== 'object') return tr;
					const trRec = tr as Record<string, unknown>;
					return {
						...trRec,
						keyframes: Array.isArray(trRec.keyframes)
							? trRec.keyframes.map((kf) =>
									kf && typeof kf === 'object'
										? copyAllExcept(kf as Record<string, unknown>, new Set(['id']))
										: kf
								)
							: trRec.keyframes
					};
				})
			: rec.tracks;
		return copyAllExcept(rec, IGNORED_MOTION_LAYER_FIELDS, { tracks });
	});
}

function normalizeSpeedRamp(value: unknown): unknown {
	if (!Array.isArray(value)) return value;
	return value.map((pt) =>
		pt && typeof pt === 'object'
			? copyAllExcept(pt as Record<string, unknown>, new Set(['id']))
			: pt
	);
}

function normalizeDemo(
	demo: unknown,
	remapItemId: (id: string) => string,
	remapPointerTrackId: (id: string) => string
): unknown {
	if (!demo || typeof demo !== 'object') return demo;
	const rec = demo as Record<string, unknown>;
	const overrides: Record<string, unknown> = {};
	if (typeof rec.screenItemId === 'string') {
		overrides.screenItemId = remapItemId(rec.screenItemId);
	}
	if (Array.isArray(rec.focus)) {
		overrides.focus = rec.focus.map((f) =>
			f && typeof f === 'object' ? copyAllExcept(f as Record<string, unknown>, new Set(['id'])) : f
		);
	}
	if (rec.cursor && typeof rec.cursor === 'object') {
		const cur = rec.cursor as Record<string, unknown>;
		const curOverrides: Record<string, unknown> = {};
		if (typeof cur.trackId === 'string') {
			curOverrides.trackId = remapPointerTrackId(cur.trackId);
		}
		if (Array.isArray(cur.points)) {
			curOverrides.points = cur.points.map((pt) =>
				pt && typeof pt === 'object'
					? copyAllExcept(pt as Record<string, unknown>, new Set(['id']))
					: pt
			);
		}
		overrides.cursor = copyAllExcept(cur, new Set(), curOverrides);
	}
	return copyAllExcept(rec, new Set(), overrides);
}

function normalizeSubtitleCues(
	item: TimelineItem,
	origin: number,
	windowStart: number,
	windowEnd: number
): unknown {
	if (!Array.isArray(item.cues)) return item.cues;
	const offset = captionTimelineOffset(item);
	const isTranscript = item.captionSource?.type === 'transcript';
	const cueWindowStart = windowStart - offset;
	const cueWindowEnd = windowEnd - offset;
	const shift = isTranscript ? 0 : origin;
	const active = [];
	for (const cue of item.cues) {
		if (cue.endFrame <= cueWindowStart || cue.startFrame >= cueWindowEnd) continue;
		const words = Array.isArray(cue.words)
			? cue.words.map((word) =>
					copyAllExcept(word as unknown as Record<string, unknown>, new Set(['id']), {
						startFrame: word.startFrame - shift,
						endFrame: word.endFrame - shift
					})
				)
			: cue.words;
		active.push(
			copyAllExcept(cue as unknown as Record<string, unknown>, new Set(['id']), {
				startFrame: cue.startFrame - shift,
				endFrame: cue.endFrame - shift,
				words
			})
		);
	}
	return active;
}

function normalizeMediaEntry(media: MediaMetadata): Record<string, unknown> {
	return copyAllExcept(media as unknown as Record<string, unknown>, IGNORED_MEDIA_FIELDS);
}

interface PrecomputedGraphIndex {
	trackById: ReadonlyMap<string, TimelineTrack>;
	sortedTracks: readonly TimelineTrack[];
	maskTrackIndex: ShapeMaskTrackIndex;
	itemsById: ReadonlyMap<string, TimelineItem>;
	/** Place in the document, which decides who is on top among items of one track. */
	positionById: ReadonlyMap<string, number>;
	timedVisualItems: readonly TimelineItem[];
	timedVisualPrefixMaxEnd: readonly number[];
	sequenceColorGradeItems: readonly TimelineItem[];
	itemsByOriginGroup: ReadonlyMap<string, readonly TimelineItem[]>;
	preparedTransitions: ReturnType<typeof prepareTransitionBlends>;
	transitionPrefixMaxEnd: readonly number[];
	pointerTrackById: ReadonlyMap<string, { id: string; samples: unknown[]; buttons: unknown[] }>;
}

function buildGraphIndex(
	tracks: readonly TimelineTrack[],
	items: readonly TimelineItem[],
	transitions: readonly TimelineTransition[],
	pointerTracks: readonly { id: string; samples: unknown[]; buttons: unknown[] }[] | undefined,
	burnSubtitles: boolean
): PrecomputedGraphIndex {
	const trackById = new Map(tracks.map((t) => [t.id, t]));
	const sortedTracks = [...tracks].sort((a, b) => a.order - b.order);
	const maskTrackIndex = buildShapeMaskTrackIndex(tracks);
	const itemsById = new Map<string, TimelineItem>();
	const positionById = new Map(items.map((item, position) => [item.id, position]));
	const timedVisualItems: TimelineItem[] = [];
	const sequenceColorGradeItems: TimelineItem[] = [];
	const itemsByOriginGroup = new Map<string, TimelineItem[]>();

	for (const item of items) {
		itemsById.set(item.id, item);
		const originGroup = item.originId ?? item.id;
		let group = itemsByOriginGroup.get(originGroup);
		if (!group) {
			group = [];
			itemsByOriginGroup.set(originGroup, group);
		}
		group.push(item);
		if (item.disabled || item.type === 'audio') continue;
		if (!burnSubtitles && item.type === 'subtitle') continue;
		if (item.sequenceColorGrade) {
			sequenceColorGradeItems.push(item);
		} else {
			timedVisualItems.push(item);
		}
	}

	timedVisualItems.sort((a, b) => a.from - b.from);
	const timedVisualPrefixMaxEnd: number[] = new Array(timedVisualItems.length);
	let maxEnd = -Infinity;
	for (let i = 0; i < timedVisualItems.length; i++) {
		const item = timedVisualItems[i]!;
		const end = item.from + item.durationInFrames;
		if (end > maxEnd) maxEnd = end;
		timedVisualPrefixMaxEnd[i] = maxEnd;
	}

	const preparedTransitions = prepareTransitionBlends([...transitions], itemsById).sort(
		(a, b) => a.window.startFrame - b.window.startFrame
	);
	const transitionPrefixMaxEnd: number[] = new Array(preparedTransitions.length);
	let maxTrEnd = -Infinity;
	for (let i = 0; i < preparedTransitions.length; i++) {
		const end = preparedTransitions[i]!.window.endFrame;
		if (end > maxTrEnd) maxTrEnd = end;
		transitionPrefixMaxEnd[i] = maxTrEnd;
	}

	const pointerTrackById = new Map((pointerTracks ?? []).map((p) => [p.id, p]));

	return {
		trackById,
		sortedTracks,
		maskTrackIndex,
		itemsById,
		positionById,
		timedVisualItems,
		timedVisualPrefixMaxEnd,
		sequenceColorGradeItems,
		itemsByOriginGroup,
		preparedTransitions,
		transitionPrefixMaxEnd,
		pointerTrackById
	};
}

/** Upper bound: count of elements with `getStart(arr[i]) < target`. */
function upperBoundStart<T>(
	arr: readonly T[],
	target: number,
	getStart: (entry: T) => number
): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (getStart(arr[mid]!) < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/**
 * Precompute project, track, item, transition, and media lookups once for an entire pass so
 * fingerprinting hundreds of segments (e.g. a 30-minute timeline) stays O(log N + K) per segment.
 */
export function createVideoFingerprintContext(
	project: Project,
	media: readonly MediaMetadata[],
	burnSubtitles: boolean
): VideoFingerprintContext {
	const definitionsByReference = new Map(
		(project.definitions ?? []).map((def) => [definitionReference(def), def])
	);
	const compositionsById = new Map<string, SubComposition>();
	for (const comp of project.timeline?.compositions ?? []) {
		compositionsById.set(comp.id, comp);
	}
	const sortedCompIds = [...compositionsById.keys()].sort();
	const compositionKeyById = new Map(sortedCompIds.map((id, idx) => [id, `c${idx}`]));
	const mediaById = new Map(media.map((entry) => [entry.id, entry]));

	const index = buildGraphIndex(
		project.timeline?.tracks ?? [],
		project.timeline?.items ?? [],
		project.timeline?.transitions ?? [],
		project.timeline?.pointerTracks,
		burnSubtitles
	);

	const timelineExtras = project.timeline
		? copyAllExcept(
				project.timeline as unknown as Record<string, unknown>,
				IGNORED_VIDEO_TIMELINE_FIELDS
			)
		: {};
	const projectRest = copyAllExcept(
		project as unknown as Record<string, unknown>,
		IGNORED_PROJECT_FIELDS
	);

	return {
		project,
		burnSubtitles,
		definitionsByReference,
		compositionsById,
		compositionKeyById,
		mediaById,
		normalizedMediaById: new Map(),
		...index,
		timelineExtras,
		projectRest
	};
}

function normalizeTimelineGraph(input: {
	index: PrecomputedGraphIndex;
	origin: number;
	windowStart: number;
	windowEnd: number;
	definitionsByReference: ReadonlyMap<string, CustomDefinition>;
	compositionKeyById: ReadonlyMap<string, string>;
	referencedMediaIds: Set<string>;
	referencedCompIds: Set<string>;
}): { graph: Record<string, unknown>; usesAbsoluteTime: boolean } {
	const {
		index,
		origin,
		windowStart,
		windowEnd,
		definitionsByReference,
		compositionKeyById,
		referencedMediaIds,
		referencedCompIds
	} = input;

	const {
		trackById,
		sortedTracks,
		maskTrackIndex,
		itemsById,
		positionById,
		timedVisualItems,
		timedVisualPrefixMaxEnd,
		sequenceColorGradeItems,
		itemsByOriginGroup,
		preparedTransitions,
		transitionPrefixMaxEnd,
		pointerTrackById
	} = index;

	// Select items that can affect any frame in [windowStart, windowEnd) in O(log N + K).
	const selectedIds = new Set<string>();
	const overlappingTransitions: TimelineTransition[] = [];

	for (const item of sequenceColorGradeItems) {
		selectedIds.add(item.id);
	}
	const itemStop = upperBoundStart(timedVisualItems, windowEnd, (item) => item.from);
	for (let i = itemStop - 1; i >= 0; i--) {
		if (timedVisualPrefixMaxEnd[i]! <= windowStart) break;
		const item = timedVisualItems[i]!;
		if (item.from + item.durationInFrames > windowStart) {
			selectedIds.add(item.id);
		}
	}

	const trStop = upperBoundStart(
		preparedTransitions,
		windowEnd,
		(entry) => entry.window.startFrame
	);
	for (let i = trStop - 1; i >= 0; i--) {
		if (transitionPrefixMaxEnd[i]! <= windowStart) break;
		const { transition, window } = preparedTransitions[i]!;
		if (window.endFrame > windowStart) {
			overlappingTransitions.push(transition);
			if (itemsById.has(transition.fromItemId)) selectedIds.add(transition.fromItemId);
			if (itemsById.has(transition.toItemId)) selectedIds.add(transition.toItemId);
		}
	}

	// Transitively pull in transform parents and demo screen items (including split siblings).
	const queue = [...selectedIds];
	while (queue.length > 0) {
		const current = itemsById.get(queue.pop()!);
		if (!current) continue;
		const addRef = (refId: string | undefined) => {
			if (!refId || selectedIds.has(refId)) return;
			if (itemsById.has(refId)) {
				selectedIds.add(refId);
				queue.push(refId);
			}
		};
		addRef(current.transformParent?.parentItemId);
		const screenId =
			current.callout?.screenItemId ??
			(current.demo?.role === 'camera' ? current.demo.screenItemId : undefined);
		if (screenId) {
			addRef(screenId);
			const original = itemsById.get(screenId);
			const originGroup = original?.originId ?? screenId;
			for (const candidate of itemsByOriginGroup.get(originGroup) ?? []) {
				if (
					candidate.originId === originGroup &&
					candidate.mediaId === original?.mediaId &&
					candidate.from < windowEnd &&
					candidate.from + candidate.durationInFrames > windowStart
				) {
					addRef(candidate.id);
				}
			}
		}
	}

	const selectedItems = [...selectedIds].map((id) => itemsById.get(id)!).filter(Boolean);

	// Collect referenced tracks (and their parent group tracks).
	const usedTrackIds = new Set<string>();
	for (const item of selectedItems) {
		let cur = trackById.get(item.trackId);
		while (cur) {
			if (usedTrackIds.has(cur.id)) break;
			usedTrackIds.add(cur.id);
			cur = cur.parentTrackId ? trackById.get(cur.parentTrackId) : undefined;
		}
	}

	// Normalize track keys and z-order densely across only the tracks active in this piece so
	// inserting an empty overlay or caption track above V1 never invalidates untouched pieces.
	const usedTracks = sortedTracks.filter((t) => usedTrackIds.has(t.id));
	const trackKeyById = new Map<string, string>();
	const usedTrackOrderRank = new Map<string, number>();
	let denseOrder = 0;
	for (let i = 0; i < usedTracks.length; i++) {
		const track = usedTracks[i]!;
		if (i > 0 && track.order > usedTracks[i - 1]!.order) denseOrder += 1;
		trackKeyById.set(track.id, `t${i}`);
		usedTrackOrderRank.set(track.id, denseOrder);
	}

	const normalizedTracks = usedTracks.map((t) =>
		copyAllExcept(t as unknown as Record<string, unknown>, IGNORED_VIDEO_TRACK_FIELDS, {
			order: usedTrackOrderRank.get(t.id) ?? 0,
			key: trackKeyById.get(t.id),
			parentTrackKey: t.parentTrackId ? (trackKeyById.get(t.parentTrackId) ?? null) : undefined
		})
	);

	// Pointer tracks referenced by selected demo items.
	const usedPointerTracks: Array<{
		id: string;
		canonical: Record<string, unknown>;
	}> = [];
	const pointerTrackKeyById = new Map<string, string>();
	for (const item of selectedItems) {
		const ptId = item.demo?.role === 'screen' ? item.demo.cursor?.trackId : undefined;
		if (!ptId || pointerTrackKeyById.has(ptId)) continue;
		const pt = pointerTrackById.get(ptId);
		if (!pt) continue;
		const canonical = copyAllExcept(pt as unknown as Record<string, unknown>, new Set(['id']));
		usedPointerTracks.push({ id: ptId, canonical });
		pointerTrackKeyById.set(ptId, '');
	}
	usedPointerTracks.sort((a, b) =>
		canonicalJson(a.canonical).localeCompare(canonicalJson(b.canonical))
	);
	usedPointerTracks.forEach((entry, idx) => pointerTrackKeyById.set(entry.id, `p${idx}`));

	let usesAbsoluteTime = false;

	const maskTargetTrackKey = (item: TimelineItem): string | null | undefined => {
		if (item.type !== 'shape' || item.isMask !== true || item.maskScope !== 'layer') {
			return undefined;
		}
		const targetTrackId = maskTrackIndex.nextPictureTrackById.get(item.trackId);
		return targetTrackId ? (trackKeyById.get(targetTrackId) ?? null) : null;
	};

	const overrides = (item: TimelineItem, extra: Record<string, unknown>) => ({
		...extra,
		maskTargetTrackKey: maskTargetTrackKey(item)
	});

	// Build a pass-1 sort key for each item without IDs so canonical item indices are independent
	// of random UUIDs.
	const sortEntries = selectedItems.map((item) => {
		const trackRank = usedTrackOrderRank.get(item.trackId) ?? 0;
		const pre = copyAllExcept(
			item as unknown as Record<string, unknown>,
			IGNORED_VIDEO_ITEM_FIELDS,
			overrides(item, {
				trackId: trackKeyById.get(item.trackId) ?? '',
				from: item.from - origin,
				transformParent: undefined,
				demo: undefined,
				callout: undefined,
				cues: undefined,
				effects: undefined,
				keyframes: undefined
			})
		);
		return {
			item,
			sortKey: `${String(trackRank).padStart(6, '0')}:${String(item.from - origin).padStart(12, '0')}:${item.durationInFrames}:${item.type}:${canonicalJson(pre)}`
		};
	});
	sortEntries.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));

	const itemKeyById = new Map<string, string>();
	sortEntries.forEach(({ item }, index) => itemKeyById.set(item.id, `i${index}`));
	const remapItemId = (id: string): string => itemKeyById.get(id) ?? `missing:${id}`;
	const remapPointerTrackId = (id: string): string =>
		pointerTrackKeyById.get(id) ?? `missing:${id}`;

	// Overlapping items at the same track height are painted in document order.
	const itemsBelow = (item: TimelineItem): number | undefined => {
		const rank = usedTrackOrderRank.get(item.trackId);
		const position = positionById.get(item.id)!;
		const end = item.from + item.durationInFrames;
		let below = 0;
		for (const other of selectedItems) {
			if (
				positionById.get(other.id)! < position &&
				usedTrackOrderRank.get(other.trackId) === rank &&
				other.from < end &&
				other.from + other.durationInFrames > item.from
			) {
				below += 1;
			}
		}
		return below || undefined;
	};

	const normalizedItems = sortEntries.map(({ item }) => {
		if (item.mediaId) referencedMediaIds.add(item.mediaId);
		if (item.fontAssetId) referencedMediaIds.add(item.fontAssetId);
		if (item.textSpans) {
			for (const span of item.textSpans) {
				if (span.fontAssetId) referencedMediaIds.add(span.fontAssetId);
			}
		}
		if (item.compositionId) referencedCompIds.add(item.compositionId);
		if (item.background?.kind === 'shader' && item.background.speed !== 0) {
			usesAbsoluteTime = true;
		}

		// Remap effect IDs to positional keys so random effect UUIDs do not bust cache while
		// effect:* keyframes stay accurately bound to their effect instance.
		const effectKeyById = new Map<string, string>();
		const normalizedEffects = Array.isArray(item.effects)
			? item.effects.map((fx, idx) => {
					const fxKey = `e${idx}`;
					if (fx.id) effectKeyById.set(fx.id, fxKey);
					if (effectUsesAbsoluteTime(fx, definitionsByReference)) usesAbsoluteTime = true;
					return copyAllExcept(fx as unknown as Record<string, unknown>, new Set(['id']), {
						effectKey: fxKey
					});
				})
			: item.effects;

		let normalizedKeyframes: Record<string, unknown> | undefined;
		if (item.keyframes) {
			normalizedKeyframes = {};
			for (const [prop, track] of Object.entries(item.keyframes)) {
				if (prop === 'volume') continue; // Audio-only keyframe lane.
				let key = prop;
				if (prop.startsWith('effect:')) {
					const parts = prop.split(':');
					if (parts.length >= 4 && parts[2]) {
						parts[2] = effectKeyById.get(parts[2]) ?? parts[2];
						key = parts.join(':');
					}
				}
				normalizedKeyframes[key] = normalizeKeyframeTrack(track);
			}
		}

		const normalizedCaptionSource = item.captionSource
			? copyAllExcept(
					item.captionSource as unknown as Record<string, unknown>,
					new Set(['clipId', 'importedAt'])
				)
			: undefined;

		const itemOverrides: Record<string, unknown> = overrides(item, {
			trackId: trackKeyById.get(item.trackId) ?? '',
			from: item.from - origin,
			itemsBelow: itemsBelow(item),
			effects: normalizedEffects,
			keyframes: normalizedKeyframes,
			vectorKeyframes: item.vectorKeyframes
				? normalizeVectorKeyframes(item.vectorKeyframes)
				: undefined,
			motionLayers: item.motionLayers ? normalizeMotionLayers(item.motionLayers) : undefined,
			speedRamp: item.speedRamp ? normalizeSpeedRamp(item.speedRamp) : undefined,
			captionSource: normalizedCaptionSource,
			cues:
				item.type === 'subtitle'
					? normalizeSubtitleCues(item, origin, windowStart, windowEnd)
					: item.cues,
			compositionId: item.compositionId
				? (compositionKeyById.get(item.compositionId) ?? item.compositionId)
				: undefined,
			transformParent: item.transformParent
				? copyAllExcept(item.transformParent as unknown as Record<string, unknown>, new Set(), {
						parentItemId: item.transformParent.parentItemId
							? remapItemId(item.transformParent.parentItemId)
							: undefined
					})
				: undefined,
			demo: item.demo ? normalizeDemo(item.demo, remapItemId, remapPointerTrackId) : undefined,
			callout: item.callout
				? copyAllExcept(item.callout as unknown as Record<string, unknown>, new Set(), {
						screenItemId: remapItemId(item.callout.screenItemId)
					})
				: undefined
		});

		return copyAllExcept(
			item as unknown as Record<string, unknown>,
			IGNORED_VIDEO_ITEM_FIELDS,
			itemOverrides
		);
	});

	const normalizedTransitions = overlappingTransitions
		.map((tr) => {
			if (transitionUsesAbsoluteTime(tr, definitionsByReference)) usesAbsoluteTime = true;
			return copyAllExcept(tr as unknown as Record<string, unknown>, IGNORED_TRANSITION_FIELDS, {
				fromItemId: remapItemId(tr.fromItemId),
				toItemId: remapItemId(tr.toItemId)
			});
		})
		.sort((a, b) => canonicalJson(a).localeCompare(canonicalJson(b)));

	return {
		graph: {
			tracks: normalizedTracks,
			items: normalizedItems,
			transitions: normalizedTransitions,
			pointerTracks: usedPointerTracks.map((entry) => entry.canonical)
		},
		usesAbsoluteTime
	};
}

function normalizeComposition(
	comp: SubComposition,
	definitionsByReference: ReadonlyMap<string, CustomDefinition>,
	compositionKeyById: ReadonlyMap<string, string>,
	referencedMediaIds: Set<string>,
	referencedCompIds: Set<string>
): Record<string, unknown> {
	const index = buildGraphIndex(
		comp.tracks,
		comp.items,
		comp.transitions,
		comp.pointerTracks,
		true
	);
	const { graph } = normalizeTimelineGraph({
		index,
		origin: 0,
		windowStart: -Infinity,
		windowEnd: Infinity,
		definitionsByReference,
		compositionKeyById,
		referencedMediaIds,
		referencedCompIds
	});
	// Include composition controls with remapped item references.
	const itemsByOrder = [...comp.items].sort((a, b) => a.from - b.from || a.id.localeCompare(b.id));
	const compItemRank = new Map(itemsByOrder.map((item, idx) => [item.id, `ci${idx}`]));
	const controls = comp.compositionControls
		? {
				...comp.compositionControls,
				controls: comp.compositionControls.controls.map((c) =>
					copyAllExcept(c as unknown as Record<string, unknown>, new Set(['name']), {
						targetItemId: compItemRank.get(c.targetItemId) ?? c.targetItemId
					})
				)
			}
		: undefined;
	return copyAllExcept(comp as unknown as Record<string, unknown>, IGNORED_COMPOSITION_FIELDS, {
		...graph,
		compositionControls: controls
	});
}

/** Build the canonical pre-hash representation of one video segment (exported for testing). */
export function buildVideoPieceFingerprintPayload(
	input: VideoPieceFingerprintInput
): Record<string, unknown> {
	const { project, media, settings, segment, environment } = input;
	const ctx =
		input.context &&
		input.context.project === project &&
		input.context.burnSubtitles === settings.burnSubtitles
			? input.context
			: createVideoFingerprintContext(project, media, settings.burnSubtitles);
	const origin = settings.startFrame + segment.firstFrame;
	const warmUpFrames = segment.splice ? 0 : (segment.warmUpFrames ?? 0);
	const windowStart = origin - warmUpFrames;
	const windowEnd = origin + segment.frameCount;

	const referencedMediaIds = new Set<string>();
	const referencedCompIds = new Set<string>();
	if (segment.splice?.mediaId) referencedMediaIds.add(segment.splice.mediaId);

	const { graph, usesAbsoluteTime } = normalizeTimelineGraph({
		index: ctx,
		origin,
		windowStart,
		windowEnd,
		definitionsByReference: ctx.definitionsByReference,
		compositionKeyById: ctx.compositionKeyById,
		referencedMediaIds,
		referencedCompIds
	});

	// Transitive closure of referenced nested compositions.
	const processedComps = new Set<string>();
	const normalizedComps: Record<string, unknown> = {};
	const compQueue = [...referencedCompIds];
	while (compQueue.length > 0) {
		const compId = compQueue.pop()!;
		if (processedComps.has(compId)) continue;
		processedComps.add(compId);
		const comp = ctx.compositionsById.get(compId);
		if (!comp) continue;
		const nestedRefs = new Set<string>();
		normalizedComps[ctx.compositionKeyById.get(compId) ?? compId] = normalizeComposition(
			comp,
			ctx.definitionsByReference,
			ctx.compositionKeyById,
			referencedMediaIds,
			nestedRefs
		);
		for (const next of nestedRefs) {
			if (!processedComps.has(next)) compQueue.push(next);
		}
	}

	// Media identities referenced by this piece (cached per pass context).
	const normalizedMedia: Record<string, unknown> = {};
	for (const id of [...referencedMediaIds].sort()) {
		let cached = ctx.normalizedMediaById.get(id);
		if (cached === undefined) {
			const entry = ctx.mediaById.get(id);
			if (entry) {
				cached = normalizeMediaEntry(entry);
				ctx.normalizedMediaById.set(id, cached);
			}
		}
		normalizedMedia[id] = cached ?? null;
	}

	// Output/encoder settings (omit startFrame because pieces are relative to their own start, and
	// omit raw `join` / `deferJoin` / `partialInput` because raw encoded pieces are join-independent
	// while joined pieces include `joinDescription`; omit `quality` and worker scheduling hints
	// already captured by `hardware`, `colorHandling`, `encoderProfile`, and `encoderConfigKey` so
	// render-ahead readiness, pass, and full export share identical keys).
	const settingsRest = copyAllExcept(
		settings as unknown as Record<string, unknown>,
		new Set([
			'startFrame',
			'join',
			'deferJoin',
			'partialInput',
			'quality',
			'encoderConfig',
			'hardwareEncode',
			'acceleration',
			'composition',
			'decoderHardwareAcceleration',
			'maxInFlight'
		])
	);

	const splicePayload = segment.splice
		? copyAllExcept(
				segment.splice as unknown as Record<string, unknown>,
				new Set(['itemId', 'input']),
				{
					joinDescription: environment.joinDescription ?? null
				}
			)
		: undefined;
	const damagePayload = segment.damage
		? {
				mode: segment.damage,
				joinDescription: environment.joinDescription ?? null
			}
		: undefined;

	return {
		rendererVersion: environment.rendererVersion ?? RENDER_AHEAD_VERSION,
		appVersion: environment.appVersion ?? RENDER_AHEAD_APP_VERSION,
		pieceKind: segment.splice ? 'splice' : 'encode',
		frameCount: segment.frameCount,
		warmUpFrames,
		keyFrameSeconds: KEY_FRAME_SECONDS,
		latencyMode: 'quality',
		quality: environment.quality,
		colorHandling: environment.colorHandling,
		hardware: environment.hardware,
		encoderProfile: environment.encoderProfile ?? null,
		encoderConfigKey: environment.encoderConfigKey ?? null,
		absoluteOriginFrame: usesAbsoluteTime ? origin : null,
		settings: settingsRest,
		splice: splicePayload,
		damage: damagePayload,
		project: ctx.projectRest,
		timelineExtras: ctx.timelineExtras,
		timeline: graph,
		compositions: normalizedComps,
		media: normalizedMedia,
		fonts: input.fontsDescriptor ?? stableFontsDescriptor(environment.fonts)
	};
}

/** Compute the SHA-256 fingerprint hex key for one video segment. */
export async function fingerprintVideoSegment(input: VideoPieceFingerprintInput): Promise<string> {
	return sha256Hex(canonicalJson(buildVideoPieceFingerprintPayload(input)));
}

/** Build the canonical pre-hash representation of one audio mix job (exported for testing). */
export function buildAudioFingerprintPayload(
	input: AudioFingerprintInput
): Record<string, unknown> {
	const { job, media, rendererVersion, appVersion } = input;
	const mediaById = new Map(media.map((entry) => [entry.id, entry]));
	const usedMediaIds = new Set<string>();
	const normalizedEntries = job.entries.map((entry) => {
		if (entry.mediaId) usedMediaIds.add(entry.mediaId);
		return copyAllExcept(
			entry as unknown as Record<string, unknown>,
			new Set(['itemId', 'trackId'])
		);
	});
	const normalizedMedia: Record<string, unknown> = {};
	for (const id of [...usedMediaIds].sort()) {
		const entry = mediaById.get(id);
		normalizedMedia[id] = entry ? normalizeMediaEntry(entry) : null;
	}
	return {
		rendererVersion: rendererVersion ?? RENDER_AHEAD_VERSION,
		appVersion: appVersion ?? RENDER_AHEAD_APP_VERSION,
		kind: 'audio',
		job: copyAllExcept(job as unknown as Record<string, unknown>, new Set(['entries']), {
			entries: normalizedEntries
		}),
		media: normalizedMedia
	};
}

/** Compute the SHA-256 fingerprint hex key for an audio mix job. */
export async function fingerprintAudioJob(input: AudioFingerprintInput): Promise<string> {
	return sha256Hex(canonicalJson(buildAudioFingerprintPayload(input)));
}
