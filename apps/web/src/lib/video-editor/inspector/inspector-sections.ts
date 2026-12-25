/**
 * The inspector section manifest: which sections a selection shows, in which
 * order and tier, and which items each section writes.
 *
 * The inspector renders exactly this list, and agent operations (`item_inspect`)
 * read the same list, so a human and an agent see the same editable surface.
 *
 * Tiers: `essential` sections are open by default, `more` sections start
 * collapsed with a one-line summary, `advanced` sections live in one drawer at
 * the bottom.
 *
 * Multi-selection: a section appears only when every selected item supports
 * it, and it writes every item in `targetIds`. Audio sections target the
 * audio that plays (a linked audio companion stands in for its video).
 */
import type { TimelineItem, TimelineItemKind } from '../project/types';
import { getLinkedItems } from '../timeline/utils/linked-items';

export type InspectorTier = 'essential' | 'more' | 'advanced';

export type InspectorSectionId =
	| 'text'
	| 'captions'
	| 'shape'
	| 'background'
	| 'timer'
	| 'composition'
	| 'frame'
	| 'appearance'
	| 'audio'
	| 'lottie'
	| 'animated-image'
	| 'effects'
	| 'text-box'
	| 'focus'
	| 'cursor'
	| 'stabilize'
	| 'follow'
	| 'hide'
	| 'crop'
	| 'speed'
	| 'eq'
	| 'audio-effects'
	| 'noise-reduction'
	| 'ducking'
	| 'pitch'
	| 'mask'
	| 'text-layout'
	| 'anchor'
	| 'parent'
	| 'corner-pin'
	| 'fade-shapes';

export interface InspectorSection {
	id: InspectorSectionId;
	tier: InspectorTier;
	/** Items this section reads and writes (audio sections resolve linked companions). */
	targetIds: string[];
}

export interface InspectorSelection {
	/** Every selected item, the primary item included. */
	items: readonly TimelineItem[];
	/** All items of the active sequence, used to resolve linked audio companions. */
	sequenceItems: readonly TimelineItem[];
	/** Whether the item's media carries an audio stream (unknown media counts as audible). */
	captureKind?: (item: TimelineItem) => string | undefined;
	hasAudio?: (item: TimelineItem) => boolean;
}

type Rule = readonly [InspectorSectionId, InspectorTier];

const VIDEO: readonly Rule[] = [
	['frame', 'essential'],
	['appearance', 'essential'],
	['audio', 'essential'],
	['focus', 'more'],
	['cursor', 'more'],
	['stabilize', 'more'],
	['follow', 'more'],
	['hide', 'more'],
	['effects', 'more'],
	['crop', 'more'],
	['speed', 'more'],
	['eq', 'more'],
	['audio-effects', 'more'],
	['noise-reduction', 'more'],
	['ducking', 'more'],
	['pitch', 'more'],
	['anchor', 'advanced'],
	['parent', 'advanced'],
	['corner-pin', 'advanced'],
	['fade-shapes', 'advanced']
];

const AUDIO: readonly Rule[] = [
	['audio', 'essential'],
	['eq', 'more'],
	['audio-effects', 'more'],
	['noise-reduction', 'more'],
	['ducking', 'more'],
	['pitch', 'more'],
	['speed', 'more'],
	['fade-shapes', 'advanced']
];

const IMAGE: readonly Rule[] = [
	['frame', 'essential'],
	['appearance', 'essential'],
	['effects', 'more'],
	['crop', 'more'],
	['animated-image', 'more'],
	['anchor', 'advanced'],
	['parent', 'advanced'],
	['corner-pin', 'advanced']
];

const RULES = {
	video: VIDEO,
	audio: AUDIO,
	image: IMAGE,
	text: [
		['text', 'essential'],
		['text-box', 'more'],
		['frame', 'more'],
		['appearance', 'more'],
		['effects', 'more'],
		['text-layout', 'advanced'],
		['anchor', 'advanced'],
		['parent', 'advanced'],
		['corner-pin', 'advanced']
	],
	subtitle: [
		['captions', 'essential'],
		['effects', 'more'],
		['frame', 'advanced'],
		['corner-pin', 'advanced']
	],
	shape: [
		['shape', 'essential'],
		['appearance', 'essential'],
		['effects', 'more'],
		['mask', 'more'],
		['frame', 'advanced'],
		['anchor', 'advanced'],
		['parent', 'advanced'],
		['corner-pin', 'advanced']
	],
	background: [
		['background', 'essential'],
		['appearance', 'more'],
		['effects', 'more']
	],
	lottie: [
		['frame', 'essential'],
		['lottie', 'essential'],
		['appearance', 'more'],
		['effects', 'more'],
		['crop', 'more'],
		['anchor', 'advanced'],
		['parent', 'advanced'],
		['corner-pin', 'advanced']
	],
	adjustment: [
		['effects', 'essential'],
		['appearance', 'essential']
	],
	composition: [
		['composition', 'essential'],
		['frame', 'more'],
		['appearance', 'more'],
		['effects', 'more'],
		['crop', 'more'],
		['anchor', 'advanced'],
		['parent', 'advanced'],
		['corner-pin', 'advanced']
	],
	controller: [
		['frame', 'essential'],
		['anchor', 'advanced'],
		['parent', 'advanced']
	]
} satisfies Record<TimelineItemKind, readonly Rule[]>;

/** Timer items are text-like items carrying `timer` settings. */
const TIMER: readonly Rule[] = [
	['timer', 'essential'],
	['appearance', 'more'],
	['effects', 'more'],
	['frame', 'advanced'],
	['anchor', 'advanced'],
	['parent', 'advanced']
];

const AUDIO_SECTIONS = new Set<InspectorSectionId>([
	'audio',
	'eq',
	'audio-effects',
	'noise-reduction',
	'ducking',
	'pitch',
	'fade-shapes'
]);

function rulesFor(item: TimelineItem, hasAudio: boolean): readonly Rule[] {
	if (item.timer) return TIMER;
	const rules = RULES[item.type] ?? [];
	if (item.type === 'video' && !hasAudio) {
		return rules.filter(([id]) => !AUDIO_SECTIONS.has(id));
	}
	if (item.type === 'composition' && hasAudio) return [...rules, ['audio', 'more']];
	return rules;
}

/** The linked audio companion split off a video clip or a nested instance. */
function linkedAudioCompanion(
	item: TimelineItem,
	sequenceItems: readonly TimelineItem[]
): TimelineItem | undefined {
	if (!item.linkedGroupId || sequenceItems.length === 0) return undefined;
	const sameSource =
		item.type === 'video' && item.mediaId
			? (candidate: TimelineItem) => candidate.mediaId === item.mediaId
			: item.type === 'composition' && item.compositionId
				? (candidate: TimelineItem) => candidate.compositionId === item.compositionId
				: undefined;
	if (!sameSource) return undefined;
	const linked = getLinkedItems(sequenceItems, item.id);
	const candidates = linked.length > 0 ? linked : sequenceItems;
	return candidates.find(
		(candidate) =>
			candidate.type === 'audio' &&
			candidate.linkedGroupId === item.linkedGroupId &&
			candidate.from === item.from &&
			candidate.durationInFrames === item.durationInFrames &&
			sameSource(candidate)
	);
}

/**
 * The audio that plays for an item: itself for audio clips, its linked audio
 * companion for a video or nested instance whose audio was split off, nothing
 * when the audio was detached or the video is silent.
 */
export function inspectorAudioTarget(
	item: TimelineItem,
	selection: Pick<InspectorSelection, 'sequenceItems' | 'hasAudio'>
): TimelineItem | null {
	if (item.type === 'audio') return item;
	if (item.type !== 'video' && item.type !== 'composition') return null;
	const companion = linkedAudioCompanion(item, selection.sequenceItems);
	if (companion) return companion;
	if (item.type === 'composition' || item.audioDetached) return null;
	return (selection.hasAudio?.(item) ?? true) ? item : null;
}

export interface FoldedSelection {
	primary: TimelineItem;
	items: TimelineItem[];
}

/**
 * Folds selected audio companions into their selected picture, so a linked
 * pair reads as one clip, as in Premiere. Returns the primary to show and the
 * folded selection.
 */
export function foldLinkedSelection(
	primary: TimelineItem,
	items: readonly TimelineItem[]
): FoldedSelection {
	const partnerOf = new Map<string, TimelineItem>();
	for (const candidate of items) {
		const companion = linkedAudioCompanion(candidate, items);
		if (companion) partnerOf.set(companion.id, candidate);
	}
	return {
		primary: partnerOf.get(primary.id) ?? primary,
		items: items.filter((candidate) => !partnerOf.has(candidate.id))
	};
}

/** Ordered sections the inspector shows for `item` within `selection`. */
export function inspectorSections(
	item: TimelineItem,
	selection: InspectorSelection
): InspectorSection[] {
	const withPrimary = selection.items.some((candidate) => candidate.id === item.id)
		? selection.items
		: [item, ...selection.items];
	const folded = foldLinkedSelection(item, [
		...new Map(withPrimary.map((candidate) => [candidate.id, candidate])).values()
	]);
	const primary = folded.primary;
	const unique = folded.items;
	const audioTargets = new Map(
		unique.map((candidate) => [candidate.id, inspectorAudioTarget(candidate, selection)])
	);
	const supported = unique.map(
		(candidate) =>
			new Map(
				rulesFor(candidate, audioTargets.get(candidate.id) !== null).map(([id]) => [id, true])
			)
	);
	const sections: InspectorSection[] = [];
	for (const [id, tier] of rulesFor(primary, audioTargets.get(primary.id) !== null)) {
		if (id === 'focus' || id === 'cursor') {
			const linked =
				primary.linkedGroupId && unique.every((i) => i.linkedGroupId === primary.linkedGroupId);
			const screen =
				unique.length === 1
					? primary
					: linked
						? unique.find(
								(i) => i.demo?.role === 'screen' || selection.captureKind?.(i) === 'screen'
							)
						: undefined;
			if (screen && screen.demo?.role !== 'camera' && selection.captureKind?.(screen) !== 'camera')
				sections.push({ id, tier, targetIds: [screen.id] });
			continue;
		}
		if (!supported.every((ids) => ids.has(id))) continue;
		const targetIds = AUDIO_SECTIONS.has(id)
			? [...new Set([...audioTargets.values()].flatMap((target) => (target ? [target.id] : [])))]
			: unique.map((candidate) => candidate.id);
		if (targetIds.length === 0) continue;
		sections.push({ id, tier, targetIds });
	}
	return sections;
}

/** Whether Enhance voice applies to the audio targets of a selection. */
export function inspectorOffersEnhanceVoice(
	targets: readonly TimelineItem[],
	isSpeech: (item: TimelineItem) => boolean
): boolean {
	return targets.some((target) => isSpeech(target) || target.audioEnhanceVoice !== undefined);
}
