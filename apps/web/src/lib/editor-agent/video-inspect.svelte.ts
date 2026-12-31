/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-unknown-returns -- Agent inspection returns JSON records shaped for the MCP contract. */
/*
 * Agent reads of the Video Editor: one item through the inspector section
 * manifest, the transcript with word timings, and the project's sequences
 * with their template fields. Reads never move the playhead or selection.
 */
import {
	inspectorSections,
	type InspectorSectionId
} from '#lib/video-editor/inspector/inspector-sections.ts';
import { formatHdrColorSummary } from '#lib/video-editor/media/hdr-color-info.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { describeCameras } from '#lib/video-editor/multicam/describe.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import {
	getAnimatablePropertiesForItem,
	resolveAnimatedItemAt
} from '#lib/video-editor/timeline/animated-properties.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
import {
	loadNumberedWords,
	numberedTranscript,
	numberedWords
} from '#lib/video-editor/transcript/speech-workflow.svelte.ts';
import { timelineTranscript } from '#lib/video-editor/transcript/timeline-transcript.svelte.ts';
import { EditorAgentOperationError } from './browser-relay';

type FieldRule = readonly (keyof TimelineItem)[] | RegExp;

/** The item fields each inspector section edits, in agent-readable units. */
const SECTION_FIELDS = {
	focus: [],
	cursor: [],
	stabilize: ['stabilization'],
	follow: ['vectorKeyframes'],
	hide: ['hideAreas'],
	text: ['text', 'textSpans', 'fontFamily', 'fontSize', 'fontWeight', 'color', 'textAlign'],
	captions: [
		'captionSource',
		'fontFamily',
		'fontSize',
		'color',
		'captionHighlightMode',
		'karaokeActiveColor',
		'karaokeActiveBackground'
	],
	shape: [
		'shapeType',
		'callout',
		'fillEnabled',
		'fillColor',
		'strokeEnabled',
		'strokeColor',
		'strokeWidth',
		'shapeCornerRadius'
	],
	background: ['background'],
	timer: ['timer'],
	composition: ['compositionId', 'compositionControlOverrides'],
	frame: ['transform'],
	appearance: ['blendMode', 'disabled'],
	audio: ['volume', 'audioFadeIn', 'audioFadeOut', 'audioEnhanceVoice', 'audioStreamIndex'],
	lottie: /^lottie/,
	'animated-image': ['speed'],
	effects: ['effects'],
	'text-box': ['textLayoutSize'],
	crop: ['crop'],
	speed: ['speed', 'isReversed', 'speedRamp'],
	eq: /^audioEq/,
	'audio-effects': ['audioEffects'],
	'noise-reduction': ['audioNoiseReductionEnabled', 'audioNoiseReductionAmount'],
	ducking: ['audioDucking'],
	pitch: /^audioPitch/,
	mask: ['isMask', 'maskType', 'maskFeather', 'maskOpacity', 'maskInvert', 'maskScope'],
	'text-layout': ['spanLayout'],
	anchor: ['transform'],
	parent: ['transformParent'],
	'corner-pin': ['cornerPin'],
	'fade-shapes': /^(audio|video)Fade|^fade(In|Out)$/
} satisfies Record<InspectorSectionId, FieldRule>;

/** Commands that write each section, so an agent can go from a read to an edit. */
const SECTION_COMMANDS = new Map<InspectorSectionId, readonly string[]>([
	[
		'focus',
		[
			'focus.add',
			'focus.update',
			'focus.remove',
			'focus.clear',
			'focus.zoomOnClicks',
			'demo.trimDeadTime',
			'focus.analyze',
			'focus.analysisStatus',
			'focus.cancelAnalysis',
			'focus.applySuggestions',
			'demo.layout',
			'demo.camera',
			'clips.reframe'
		]
	],
	[
		'cursor',
		[
			'cursor.import',
			'cursor.set',
			'cursor.addPoint',
			'cursor.updatePoint',
			'cursor.removePoint',
			'cursor.remove'
		]
	],
	['shape', ['callout.add', 'callout.set']],
	['stabilize', ['clip.stabilize']],
	['follow', ['motion.follow']],
	['hide', ['clip.hide']],
	['text', ['text.set', 'text.style']],
	['captions', ['captions.style']],
	['composition', ['template.setFields']],
	['frame', ['item.transform', 'keyframes.add', 'keyframes.setEasing']],
	['appearance', ['clip.setEnabled', 'clip.blend', 'keyframes.add']],
	['mask', ['mask.set']],
	['audio', ['audio.gain', 'audio.fade', 'audio.enhanceVoice']],
	[
		'effects',
		[
			'effect.add',
			'effect.set',
			'effect.remove',
			'color.adjust',
			'color.auto',
			'color.match',
			'color.look',
			'color.lut'
		]
	],
	['crop', ['item.crop']],
	['speed', ['clip.speed', 'clip.speedRamp', 'clip.reverse']],
	['eq', ['audio.eq']],
	['noise-reduction', ['audio.noiseReduction']],
	['ducking', ['audio.ducking']]
]);

function sectionValues(item: TimelineItem, rule: FieldRule) {
	const wanted = (key: string) =>
		rule instanceof RegExp ? rule.test(key) : rule.some((field) => field === key);
	return Object.fromEntries(
		Object.entries(item).flatMap(([key, value]) =>
			value !== undefined && wanted(key) ? [[key, $state.snapshot(value)]] : []
		)
	);
}

function hasAudio(item: TimelineItem): boolean {
	return !item.mediaId || mediaPool.get(item.mediaId)?.hasAudio !== false;
}

/** One item as the inspector shows it: ordered sections with tier, targets and values at `frame`. */
export function inspectVideoItem(itemId: string, frame?: number) {
	const item = timelineStore.itemById.get(itemId);
	if (!item)
		throw new EditorAgentOperationError('missing_target', `Timeline item ${itemId} does not exist`);
	const at = Math.min(
		Math.max(frame ?? timelineStore.currentFrame, item.from),
		item.from + item.durationInFrames - 1
	);
	const resolved = resolveAnimatedItemAt(item, at);
	const screen = item.demo?.role === 'screen' ? item.demo : undefined;
	const cursor = screen?.cursor;
	const pointer = timelineStore.pointerTracks.find((t) => t.id === cursor?.trackId);
	const composition = item.compositionId
		? sequenceStore.compositionById.get(item.compositionId)
		: undefined;
	const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
	const hdrSummary = formatHdrColorSummary(media?.color);
	return {
		item_id: item.id,
		type: item.type,
		label: item.label,
		track_id: item.trackId,
		from_frame: item.from,
		duration_frames: item.durationInFrames,
		media_id: item.mediaId ?? null,
		hdr: hdrSummary ? (media?.color?.hdr ?? null) : null,
		color_summary: hdrSummary,
		...(item.multicam && { multicam: describeCameras(item.id) }),
		locked: isTrackEffectivelyLocked(item.trackId, timelineStore.tracks),
		values_at_frame: at,
		sections: inspectorSections(item, {
			items: [item],
			sequenceItems: timelineStore.items,
			captureKind: (i) => (i.mediaId ? mediaPool.get(i.mediaId)?.capture?.kind : undefined),
			hasAudio
		}).map((section) => ({
			id: section.id,
			tier: section.tier,
			target_ids: section.targetIds,
			values:
				section.id === 'focus'
					? { framing: screen?.framing, zooms: screen?.focus ?? [] }
					: section.id === 'cursor'
						? {
								...cursor,
								points: cursor?.points?.map((p) => ({ id: p.id, time: p.time })),
								samples: pointer?.samples.length ?? 0,
								clicks: pointer?.buttons.filter((b) => b.down).length ?? 0
							}
						: sectionValues(
								section.targetIds[0] === item.id
									? resolved
									: (timelineStore.itemById.get(section.targetIds[0]!) ?? resolved),
								SECTION_FIELDS[section.id]
							),
			commands: SECTION_COMMANDS.get(section.id) ?? []
		})),
		template_fields:
			composition?.compositionControls?.controls.map((control) => ({
				id: control.id,
				name: control.name,
				kind: control.kind,
				default_value: control.defaultValue,
				value: item.compositionControlOverrides?.[control.id] ?? control.defaultValue
			})) ?? [],
		animatable_properties: getAnimatablePropertiesForItem(item),
		keyframes: Object.fromEntries(
			Object.entries(item.keyframes ?? {}).flatMap(([property, track]) =>
				track?.frames.length
					? [
							[
								property,
								track.frames.map((local, index) => ({
									frame: item.from + local,
									value: track.values[index],
									easing: track.easings?.[index] ?? 'linear'
								}))
							]
						]
					: []
			)
		)
	};
}

function roundTranscriptSeconds(frame: number, fps: number): number {
	return Math.round((frame / Math.max(1, fps)) * 1000) / 1000;
}

/** The words on the timeline by number, or with `full` every field of each word. */
export async function inspectVideoTranscript(args: {
	itemId?: string;
	words?: string;
	offset: number;
	limit: number;
	full: boolean;
}): Promise<Record<string, unknown>> {
	if (args.itemId && !timelineStore.itemById.has(args.itemId))
		throw new EditorAgentOperationError(
			'missing_target',
			`Timeline item ${args.itemId} does not exist`
		);
	await loadNumberedWords();
	const scope = args.itemId ? [args.itemId] : undefined;
	if (args.words !== undefined) {
		const named = numberedWords(args.words, scope);
		if (!named.ok) throw new EditorAgentOperationError('invalid_operation', named.message);
		const fps = timelineStore.fps;
		const matched = named.words;
		const page = matched.slice(args.offset, args.offset + args.limit);
		const hasMore = args.offset + args.limit < matched.length;
		const first = page[0];
		const last = page.at(-1);
		if (args.full) {
			return {
				fps,
				word_count: matched.length,
				...(hasMore && { next_offset: args.offset + args.limit }),
				words: page.map((word) => ({
					id: word.id,
					number: word.number,
					text: word.text,
					item_id: word.sourceItemId,
					media_id: word.mediaId,
					source_start_seconds: word.start,
					source_end_seconds: word.end,
					timeline_start_frame: word.timelineStartFrame,
					timeline_end_frame: word.timelineEndFrame
				}))
			};
		}
		return {
			fps,
			format: 'number:word start-end (timeline seconds)',
			word_count: matched.length,
			...(first &&
				last && {
					start_seconds: roundTranscriptSeconds(first.timelineStartFrame, fps),
					end_seconds: roundTranscriptSeconds(last.timelineEndFrame, fps)
				}),
			...(hasMore && { next_offset: args.offset + args.limit }),
			words: page.map(
				(word) =>
					`${word.number}:${word.text} ${roundTranscriptSeconds(word.timelineStartFrame, fps)}-${roundTranscriptSeconds(word.timelineEndFrame, fps)}`
			)
		};
	}
	const words = timelineTranscript(scope);
	const untranscribed = words.length === 0 && {
		next_step: 'These clips have no words yet. Run speech.transcribe.'
	};
	if (!args.full)
		return {
			format: 'timeline seconds | number:word',
			...numberedTranscript({ clipIds: scope, offset: args.offset, limit: args.limit }),
			...untranscribed
		};
	return {
		fps: timelineStore.fps,
		word_count: words.length,
		...(args.offset + args.limit < words.length && { next_offset: args.offset + args.limit }),
		words: words.slice(args.offset, args.offset + args.limit).map((word) => ({
			id: word.id,
			number: word.number,
			text: word.text,
			item_id: word.sourceItemId,
			media_id: word.mediaId,
			source_start_seconds: word.start,
			source_end_seconds: word.end,
			timeline_start_frame: word.timelineStartFrame,
			timeline_end_frame: word.timelineEndFrame
		})),
		...untranscribed
	};
}

/** Every sequence of the project, the active one marked, with published template fields. */
export function videoSequenceSummaries(): Record<string, unknown>[] {
	const active = sequenceStore.activeSequenceId ?? 'root';
	const root = sequenceStore.rootResolution;
	return [
		{
			id: 'root',
			name: 'Main',
			width: root.width,
			height: root.height,
			fps: root.fps,
			active: active === 'root'
		},
		...sequenceStore.compositions.map((composition) => ({
			id: composition.id,
			name: composition.name,
			width: composition.width,
			height: composition.height,
			fps: composition.fps,
			duration_frames: composition.durationInFrames,
			active: active === composition.id,
			template_fields:
				composition.compositionControls?.controls.map((control) => ({
					id: control.id,
					name: control.name,
					kind: control.kind,
					default_value: control.defaultValue
				})) ?? []
		}))
	];
}
