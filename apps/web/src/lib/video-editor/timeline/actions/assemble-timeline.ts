/*
 * Builds a whole edit from an ordered list of segments: clips cut from source
 * media or plain slates, each with an optional look, preview, countdown, text
 * and transition, plus music beds under them. Everything lands in one history
 * entry and stays ordinary, individually editable timeline items.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type {
	CropSettings,
	ItemTransform,
	TimelineItem,
	TimelineItemKind
} from '../../project/types';
import { mediaTimelineKind } from '../../media/media-drop-placement';
import { sequenceStore } from '../../sequences/sequence-store.svelte';
import type { TimerSettings } from '../../timers/timer';
import { execute } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { transitionsStore } from './transitions-store.svelte';
import { isTrackEffectivelyLocked } from '../utils/track-groups';
import { addEffect } from './effects';
import { mediaClipItem } from './insert-media';
import { addMarker, updateMarker } from './items';
import { ensureOpenTrackForRange } from './track-placement';
import { addTransition } from './transitions.svelte';

export const ASSEMBLY_POSITIONS = [
	'top-left',
	'top',
	'top-right',
	'left',
	'center',
	'right',
	'bottom-left',
	'bottom',
	'bottom-right'
] as const;
export type AssemblyPosition = (typeof ASSEMBLY_POSITIONS)[number];

export interface AssemblyTimer {
	settings: TimerSettings;
	digitColor: string;
	fontFamily?: string;
	/** Canvas pixels. */
	size: number;
	margin: number;
	position: AssemblyPosition;
	/** Restarts the countdown at this interval instead of counting the segment once. */
	everySeconds?: number;
}

export interface AssemblyText {
	text: string;
	position: AssemblyPosition;
	/** Canvas pixels. */
	size: number;
	color: string;
	/** Seconds the text stays from the start of its segment; absent keeps it for the whole segment. */
	seconds?: number;
}

export interface AssemblyTransition {
	presentation: string;
	seconds: number;
}

export interface AssemblyLook {
	grayscale: boolean;
	crop?: CropSettings;
	/** Shown behind a cropped clip: a hex colour or an image. */
	background?: { color: string } | { media: MediaMetadata };
}

/** One stretch of the finished video. */
export interface AssemblySegment {
	name: string;
	source: { media: MediaMetadata; inSeconds: number } | { color: string };
	seconds: number;
	look: AssemblyLook;
	/** Volume of the clip's own sound, 0 to 1. */
	sound: number;
	timer?: AssemblyTimer;
	text?: AssemblyText;
	/** Transition from the previous segment into this one. */
	transition?: AssemblyTransition;
	fadeInSeconds?: number;
	fadeOutSeconds?: number;
	/** Adds a named marker (a chapter in exports) at the segment start. */
	chapter: boolean;
}

export interface AssemblyMusic {
	media: MediaMetadata[];
	/** Where playback starts inside each file. */
	inSeconds: number;
	fromSeconds: number;
	toSeconds: number;
	volume: number;
	/** Seconds two consecutive songs overlap. */
	crossfadeSeconds: number;
	fadeInSeconds: number;
	fadeOutSeconds: number;
}

export interface AssemblyPlan {
	segments: AssemblySegment[];
	music: AssemblyMusic[];
	/** First frame of the edit. */
	startFrame: number;
	/** Removes the sequence's current items, transitions and markers first. */
	replace: boolean;
}

export interface AssemblyReceipt {
	durationSeconds: number;
	segments: { name: string; start: number; seconds: number; clip: string }[];
	warnings: string[];
}

/** Lifts the midtones so a black and white clip reads as a lighter, separate moment. */
const GRAYSCALE_LIFT = {
	masterShadowX: 0.2,
	masterShadowY: 0.29,
	masterHighlightX: 0.7,
	masterHighlightY: 0.86
};

function anchoredBox(
	position: AssemblyPosition,
	width: number,
	height: number,
	margin: number
): ItemTransform {
	const canvasWidth = sequenceStore.activeWidth;
	const canvasHeight = sequenceStore.activeHeight;
	const horizontal = canvasWidth / 2 - width / 2 - margin;
	const vertical = canvasHeight / 2 - height / 2 - margin;
	// Item transforms are offsets from the canvas centre.
	return {
		x: position.endsWith('left') ? -horizontal : position.endsWith('right') ? horizontal : 0,
		y: position.startsWith('top') ? -vertical : position.startsWith('bottom') ? vertical : 0,
		width,
		height,
		rotation: 0
	};
}

/** Scales the cropped region of a clip so it fills most of the canvas, centred. */
function croppedTransform(
	media: MediaMetadata,
	crop: CropSettings,
	margin: number
): Required<Pick<TimelineItem, 'transform' | 'crop'>> {
	const canvasWidth = sequenceStore.activeWidth;
	const canvasHeight = sequenceStore.activeHeight;
	const sourceWidth = (media.width || canvasWidth) * (1 - crop.left - crop.right);
	const sourceHeight = (media.height || canvasHeight) * (1 - crop.top - crop.bottom);
	const scale = Math.min(
		(canvasWidth - margin * 2) / sourceWidth,
		(canvasHeight - margin * 2) / sourceHeight
	);
	return {
		crop: { ...crop, refit: true },
		transform: {
			x: 0,
			y: 0,
			width: Math.round(sourceWidth * scale),
			height: Math.round(sourceHeight * scale),
			rotation: 0
		}
	};
}

function clearSequence(): void {
	const locked = timelineStore.items.some((item) =>
		isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	);
	if (locked) throw new Error('A locked track has items. Unlock it before replacing the edit.');
	transitionsStore.setAll([]);
	timelineStore._setItems([]);
	timelineStore._setMarkers([]);
}

export function assembleTimeline(plan: AssemblyPlan): AssemblyReceipt {
	return execute('ASSEMBLE_TIMELINE', (): AssemblyReceipt => {
		if (plan.replace) clearSequence();
		const { fps } = timelineStore;
		const warnings: string[] = [];
		const lastTrack = new Map<string, string>();
		/** Keeps items of one role (clips, timers, texts) together on one track. */
		const place = (
			role: string,
			itemType: TimelineItemKind,
			from: number,
			durationInFrames: number
		): string => {
			const audio = itemType === 'audio';
			const track = ensureOpenTrackForRange({
				kind: audio ? 'audio' : 'video',
				itemType,
				from,
				durationInFrames,
				preferredTrackId: lastTrack.get(role),
				stacking: role === 'overlay' && !lastTrack.has(role) ? 'top' : undefined
			});
			lastTrack.set(role, track.id);
			return track.id;
		};
		const canvas = { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight };
		const canvasBox: ItemTransform = { x: 0, y: 0, ...canvas, rotation: 0 };

		// Boundaries are rounded from running totals so long edits never drift.
		let elapsed = 0;
		const ranges = plan.segments.map((segment) => {
			const from = plan.startFrame + Math.round(elapsed * fps);
			elapsed += segment.seconds;
			return { from, durationInFrames: plan.startFrame + Math.round(elapsed * fps) - from };
		});

		const slateItem = (from: number, durationInFrames: number, color: string, label: string) =>
			({
				id: crypto.randomUUID(),
				from,
				durationInFrames,
				label,
				type: 'shape',
				shapeType: 'rectangle',
				fillType: 'solid',
				fillColor: color,
				fillEnabled: true,
				strokeEnabled: false,
				transform: canvasBox
			}) satisfies Omit<TimelineItem, 'trackId'>;

		// Backgrounds go in first so they sit under the clips of the same moment.
		const clips = plan.segments.map((segment, index) => {
			const { from, durationInFrames } = ranges[index]!;
			const extras: string[] = [];
			const pictures: string[] = [];
			const { background } = segment.look;
			if (background && 'media' in segment.source) {
				const item =
					'color' in background
						? slateItem(from, durationInFrames, background.color, segment.name)
						: {
								...mediaClipItem(background.media, {
									trackId: '',
									from,
									durationInFrames,
									fps,
									canvas
								}),
								transform: canvasBox
							};
				timelineStore._addItem({
					...item,
					trackId: place('clip', item.type, from, durationInFrames)
				});
				extras.push(item.id);
				pictures.push(item.id);
			}

			let clip: TimelineItem;
			if ('color' in segment.source) {
				clip = {
					...slateItem(from, durationInFrames, segment.source.color, segment.name),
					trackId: place('clip', 'shape', from, durationInFrames)
				};
			} else {
				const { media, inSeconds } = segment.source;
				const base = mediaClipItem(media, {
					trackId: place(
						background ? 'framed' : 'clip',
						mediaTimelineKind(media),
						from,
						durationInFrames
					),
					from,
					durationInFrames,
					fps,
					canvas,
					label: segment.name
				});
				clip = { ...base, volume: segment.sound };
				if (base.sourceFps !== undefined && base.sourceDuration !== undefined) {
					clip.sourceStart = Math.round(inSeconds * base.sourceFps);
					clip.sourceEnd = Math.min(
						base.sourceDuration,
						clip.sourceStart + Math.round((durationInFrames / fps) * base.sourceFps)
					);
				}
				if (segment.look.crop)
					Object.assign(
						clip,
						croppedTransform(
							media,
							segment.look.crop,
							background ? Math.round(canvas.height * 0.07) : 0
						)
					);
			}
			if (segment.fadeInSeconds) {
				clip.fadeIn = segment.fadeInSeconds;
				clip.audioFadeIn = segment.fadeInSeconds;
			}
			if (segment.fadeOutSeconds) {
				clip.fadeOut = segment.fadeOutSeconds;
				clip.audioFadeOut = segment.fadeOutSeconds;
			}
			timelineStore._addItem(clip);
			if (segment.look.grayscale) {
				addEffect(clip.id, 'gpu-grayscale', { amount: 1 });
				addEffect(clip.id, 'gpu-curves', { ...GRAYSCALE_LIFT });
			}
			pictures.push(clip.id);
			return { clip, extras, pictures };
		});

		plan.segments.forEach((segment, index) => {
			const { from, durationInFrames } = ranges[index]!;
			const { clip, extras } = clips[index]!;
			if (segment.timer) {
				const { timer } = segment;
				const step = timer.everySeconds ?? segment.seconds;
				// Repeated countdowns stay unlinked: trimming the long clip must not trim them all.
				for (let start = 0; start < segment.seconds; start += step) {
					const seconds = Math.min(step, segment.seconds - start);
					const timerFrom = from + Math.round(start * fps);
					const timerFrames = from + Math.round((start + seconds) * fps) - timerFrom;
					if (timerFrames < 1) break;
					const id = crypto.randomUUID();
					timelineStore._addItem({
						id,
						trackId: place('overlay', 'text', timerFrom, timerFrames),
						type: 'text',
						label: segment.name,
						from: timerFrom,
						durationInFrames: timerFrames,
						timer: { ...timer.settings },
						text: String(Math.ceil(seconds)),
						fontFamily: timer.fontFamily ?? 'sans-serif',
						fontSize: Math.round(timer.size * 0.36),
						fontWeight: 800,
						fontStyle: 'italic',
						color: timer.digitColor,
						textAlign: 'center',
						verticalAlign: 'middle',
						transform: anchoredBox(timer.position, timer.size, timer.size, timer.margin)
					});
					if (timer.everySeconds === undefined) extras.push(id);
				}
			}
			if (segment.text) {
				const { text } = segment;
				const frames =
					text.seconds === undefined
						? durationInFrames
						: Math.min(durationInFrames, Math.max(1, Math.round(text.seconds * fps)));
				const id = crypto.randomUUID();
				const lines = text.text.split('\n').length;
				timelineStore._addItem({
					id,
					trackId: place('text', 'text', from, frames),
					type: 'text',
					label: text.text,
					text: text.text,
					from,
					durationInFrames: frames,
					fontFamily: 'Manrope',
					fontSize: text.size,
					fontWeight: 700,
					color: text.color,
					textAlign: text.position.endsWith('left')
						? 'left'
						: text.position.endsWith('right')
							? 'right'
							: 'center',
					verticalAlign: 'middle',
					transform: anchoredBox(
						text.position,
						Math.round(canvas.width * 0.8),
						Math.round(text.size * 1.4 * lines),
						Math.round(canvas.height * 0.03)
					)
				});
				extras.push(id);
			}
			// Linked items move, trim and delete together when the edit is changed by hand.
			if (extras.length) {
				const linkedGroupId = crypto.randomUUID();
				timelineStore._updateItems(
					[clip.id, ...extras].map((id) => ({ id, patch: { linkedGroupId } }))
				);
			}
			if (segment.chapter) updateMarker(addMarker(from), { label: segment.name });
		});

		plan.segments.forEach((segment, index) => {
			const { transition } = segment;
			const previous = clips[index - 1];
			if (!transition || !previous) return;
			const before = plan.segments[index - 1]!;
			const current = clips[index]!;
			const fullFrame = [before, segment].every(
				(entry) => 'media' in entry.source && !entry.look.background
			);
			if (!fullFrame) {
				// Transitions join two full-frame clips; anything else dips through black.
				const fade = transition.seconds / 2;
				timelineStore._updateItems([
					...(before.fadeOutSeconds === undefined
						? previous.pictures.map((id) => ({ id, patch: { fadeOut: fade } }))
						: []),
					...(segment.fadeInSeconds === undefined
						? current.pictures.map((id) => ({ id, patch: { fadeIn: fade } }))
						: [])
				]);
				return;
			}
			const frames = Math.round(transition.seconds * fps);
			// Centred on the cut when both sources have spare frames, otherwise on the side that has.
			const placed = [0.5, 1, 0].some((alignment) => {
				try {
					addTransition(previous.clip.id, current.clip.id, 'crossfade', frames, {
						presentation: transition.presentation,
						alignment
					});
					return true;
				} catch {
					return false;
				}
			});
			if (!placed)
				warnings.push(
					`Hard cut into "${segment.name}": a transition needs ${transition.seconds} s of unused footage before or after that cut, or longer clips.`
				);
		});

		for (const bed of plan.music) addMusicBed(bed, plan.startFrame, fps, place, warnings);

		return {
			durationSeconds: elapsed,
			segments: plan.segments.map((segment, index) => ({
				name: segment.name,
				start: Math.round(((ranges[index]!.from - plan.startFrame) / fps) * 100) / 100,
				seconds: segment.seconds,
				clip: clips[index]!.clip.id
			})),
			warnings
		};
	});
}

/** Plays the songs in order, repeating the list until the range is full. */
function addMusicBed(
	bed: AssemblyMusic,
	startFrame: number,
	fps: number,
	place: (
		role: string,
		itemType: TimelineItemKind,
		from: number,
		durationInFrames: number
	) => string,
	warnings: string[]
): void {
	const end = startFrame + Math.round(bed.toSeconds * fps);
	const first = startFrame + Math.round(bed.fromSeconds * fps);
	const overlap = Math.round(bed.crossfadeSeconds * fps);
	let from = first;
	let song = 0;
	while (from < end) {
		const media = bed.media[song % bed.media.length]!;
		const available = Math.floor((media.duration - bed.inSeconds) * fps);
		if (available <= overlap * 2) {
			warnings.push(`Skipped "${media.fileName}": it is shorter than the crossfade.`);
			bed.media = bed.media.filter((candidate) => candidate !== media);
			if (!bed.media.length) return;
			continue;
		}
		const durationInFrames = Math.min(available, end - from);
		const last = from + durationInFrames >= end;
		const base = mediaClipItem(media, {
			trackId: place(`music-${song % 2}`, 'audio', from, durationInFrames),
			from,
			durationInFrames,
			fps,
			canvas: { width: sequenceStore.activeWidth, height: sequenceStore.activeHeight }
		});
		const sourceFps = base.sourceFps ?? fps;
		const sourceStart = Math.round(bed.inSeconds * sourceFps);
		timelineStore._addItem({
			...base,
			type: 'audio',
			transform: undefined,
			sourceStart,
			sourceEnd: sourceStart + Math.round((durationInFrames / fps) * sourceFps),
			volume: bed.volume,
			audioFadeIn: from === first ? bed.fadeInSeconds : bed.crossfadeSeconds,
			audioFadeOut: last ? bed.fadeOutSeconds : bed.crossfadeSeconds
		});
		if (last) return;
		from += durationInFrames - overlap;
		song++;
	}
}
