import { legacyCssEffectToGpu, type LegacyCssEffectType } from '../effects/legacy-css-effects';
import type { ItemEffect } from '../effects/types';
import { normalizeTransitionPresentation } from '../transitions/presentation-aliases';
import type {
	Project,
	ProjectTimeline,
	SubComposition,
	TimelineItem,
	TimelineTrack,
	TimelineTransition
} from './types';
import { migrateProjectEasings } from './easing-migration';
import { bakeLiveMotion } from './legacy-live-motion/bake';
import type { LegacyLiveMotionItem } from './legacy-live-motion/types';

export const CURRENT_SCHEMA_VERSION = 19;

export interface ProjectMigration {
	version: number;
	description: string;
	migrate(project: Project): Project;
}

function collapseTransitionVariant(transition: TimelineTransition): TimelineTransition {
	if (!transition.presentation) return transition;
	const { presentation, properties } = normalizeTransitionPresentation(
		transition.presentation,
		transition.properties
	);
	return presentation === transition.presentation
		? transition
		: { ...transition, presentation, properties };
}

function renumberTracks(tracks: TimelineTrack[]): TimelineTrack[] {
	return tracks
		.map((track, index) => ({ track, index }))
		.sort((left, right) => {
			const byOrder = (left.track.order ?? left.index) - (right.track.order ?? right.index);
			return byOrder || left.index - right.index;
		})
		.map(({ track }, order) => ({ ...track, order }));
}

function backfillOriginIds(items: TimelineItem[]): TimelineItem[] {
	return items.map((item) => (item.originId ? item : { ...item, originId: item.id }));
}

// Freeze the legacy pairing rule before clips can be independently moved or removed.
function persistCompositionAudioOwnership(items: TimelineItem[]): TimelineItem[] {
	return items.map((item) => {
		if (item.type !== 'composition' || !item.compositionId || item.audioDetached !== undefined)
			return item;
		const companion = items.some(
			(candidate) =>
				candidate.type === 'audio' &&
				candidate.compositionId === item.compositionId &&
				candidate.from === item.from &&
				candidate.durationInFrames === item.durationInFrames &&
				(!item.linkedGroupId || candidate.linkedGroupId === item.linkedGroupId)
		);
		return { ...item, audioDetached: companion };
	});
}

interface StoredCssEffect {
	id: string;
	enabled: boolean;
	type: LegacyCssEffectType;
	amount?: number;
}

// CSS-filter effects stored `{ type, amount }`; the GPU model is the only one now.
function convertLegacyCssEffects(effects: ItemEffect[] | undefined): ItemEffect[] | undefined {
	if (!effects) return effects;
	let changed = false;
	// SAFETY: Stored projects predating schema 12 hold CSS-shaped effects the current type no longer names; `type` is checked before any CSS field is read.
	const stored = effects as ReadonlyArray<ItemEffect | StoredCssEffect>;
	const converted = stored.map((effect): ItemEffect => {
		if (effect.type === 'gpu') return effect;
		changed = true;
		const target = legacyCssEffectToGpu(effect.type, effect.amount ?? 0);
		return {
			type: 'gpu',
			id: effect.id,
			enabled: effect.enabled && target.enabled,
			effectId: target.effectId,
			params: target.params
		} satisfies ItemEffect;
	});
	return changed ? converted : effects;
}

function migrateLegacyCssEffects(items: TimelineItem[]): TimelineItem[] {
	return items.map((item) => {
		const effects = convertLegacyCssEffects(item.effects);
		return effects === item.effects ? item : { ...item, effects };
	});
}

function migrateTimelineIdentity(timeline: ProjectTimeline): ProjectTimeline {
	return {
		...timeline,
		tracks: renumberTracks(timeline.tracks),
		items: backfillOriginIds(timeline.items),
		transitions: timeline.transitions?.map((transition) => ({
			...transition,
			alignment: transition.alignment ?? 0.5
		})),
		compositions: timeline.compositions?.map((composition) => ({
			...composition,
			tracks: renumberTracks(composition.tracks),
			items: backfillOriginIds(composition.items),
			transitions: composition.transitions.map((transition) => ({
				...transition,
				alignment: transition.alignment ?? 0.5
			}))
		}))
	};
}

const CROP_KEYFRAME_PROPERTIES = [
	'cropLeft',
	'cropRight',
	'cropTop',
	'cropBottom',
	'cropSoftness'
] as const;

/** Before schema 16 a composition could open in the Motion page instead of the Edit timeline. */
type LegacySubComposition = SubComposition & { editorKind?: 'sequence' | 'composite-2d' };

function isLegacyMotionComposition(composition: SubComposition): boolean {
	// SAFETY: documents older than schema 16 may still carry the removed optional field.
	return (composition as LegacySubComposition).editorKind === 'composite-2d';
}

/**
 * Every composition becomes an ordinary nested sequence. Canvas, background,
 * duration and template fields carry over unchanged, so instances render the same.
 */
function openCompositionsAsSequences(project: Project): Project {
	if (!project.timeline?.compositions) return project;
	return {
		...project,
		timeline: {
			...project.timeline,
			compositions: project.timeline.compositions.map((composition) => {
				// SAFETY: documents older than schema 16 may still carry the removed optional field.
				const { editorKind: _editorKind, ...sequence } = composition as LegacySubComposition;
				return sequence;
			})
		}
	};
}

/**
 * Behaviours, property links and expressions became keyframes over each clip's
 * range, sampled with the evaluators that rendered them. Saved animations keep
 * their keyframes and motion layers; their behaviours have no keyframe form.
 */
function bakeProjectLiveMotion(project: Project): Project {
	const timeline = project.timeline;
	return {
		...project,
		...(timeline && {
			timeline: {
				...timeline,
				items: bakeLiveMotion(timeline.items, project.metadata),
				compositions: timeline.compositions?.map((composition) => ({
					...composition,
					items: bakeLiveMotion(composition.items, composition)
				}))
			}
		}),
		animationPresets: project.animationPresets?.map((preset) => {
			// SAFETY: presets saved before schema 16 may still carry the removed behaviours field.
			const { motionModifiers: _behaviours, ...rest } = preset as typeof preset & {
				motionModifiers?: LegacyLiveMotionItem['motionModifiers'];
			};
			return rest;
		})
	};
}

function recoverGeneratedMotionFill(item: TimelineItem): TimelineItem {
	if (item.type !== 'video' || item.mediaId || item.compositionId) return item;
	const solid =
		item.shapeType === 'rectangle' &&
		Boolean(item.fillColor) &&
		(item.fillType === undefined || item.fillType === 'solid');
	const gradient =
		item.fillType === 'linear' &&
		Boolean(item.gradientStartColor) &&
		Boolean(item.gradientEndColor) &&
		(item.shapeType === undefined || item.shapeType === 'rectangle');
	if (!solid && !gradient) return item;
	return { ...item, type: 'shape', shapeType: 'rectangle' };
}

function migrateCropKeyframesToPixels(
	items: TimelineItem[],
	projectWidth: number,
	projectHeight: number
): TimelineItem[] {
	return items.map((item) => {
		if (!item.keyframes) return item;
		const width = Math.max(
			1,
			item.compositionWidth ?? item.sourceWidth ?? item.transform?.width ?? projectWidth
		);
		const height = Math.max(
			1,
			item.compositionHeight ?? item.sourceHeight ?? item.transform?.height ?? projectHeight
		);
		const softnessDimension = Math.min(width, height);
		let changed = false;
		const keyframes = { ...item.keyframes };
		for (const property of CROP_KEYFRAME_PROPERTIES) {
			const track = item.keyframes[property];
			if (!track) continue;
			const dimension =
				property === 'cropLeft' || property === 'cropRight'
					? width
					: property === 'cropTop' || property === 'cropBottom'
						? height
						: softnessDimension;
			const values = track.values.map((value) => {
				// The old inspector and canvas gizmo wrote ratios. Values outside the
				// ratio range could only have come from the pixel-labelled graph editor.
				if (Math.abs(value) > 1) return value;
				changed = true;
				return value * dimension;
			});
			keyframes[property] = { ...track, values };
		}
		return changed ? { ...item, keyframes } : item;
	});
}

/**
 * Scene-description caption layers are no longer generated or kept in sync with their clip.
 * Their clip-local cue frames become sequence frames so the text stays where it was.
 */
function detachSceneCaptionLayer(item: TimelineItem): TimelineItem {
	// SAFETY: 'ai-captions' left the CaptionSource union with this migration; saved projects can still hold it.
	const source = item.captionSource as { type: string } | undefined;
	if (source?.type !== 'ai-captions') return item;
	const shift = (frame: number) => frame + item.from;
	const { captionSource: _removed, ...rest } = item;
	return {
		...rest,
		cues: item.cues?.map((cue) => ({
			...cue,
			startFrame: shift(cue.startFrame),
			endFrame: shift(cue.endFrame),
			words: cue.words?.map((word) => ({
				...word,
				startFrame: shift(word.startFrame),
				endFrame: shift(word.endFrame)
			}))
		}))
	};
}

/**
 * Append-only project migrations keyed by their target version. Never change
 * an existing migration after release. Add the next version instead.
 */
const PROJECT_MIGRATIONS: ReadonlyMap<number, ProjectMigration> = new Map([
	[
		2,
		{
			version: 2,
			description: 'Add reusable sequence storage',
			migrate: (project) => project
		}
	],
	[
		3,
		{
			version: 3,
			description: 'Stabilize timeline identities and transition alignment',
			migrate: (project) =>
				project.timeline
					? { ...project, timeline: migrateTimelineIdentity(project.timeline) }
					: project
		}
	],
	[
		4,
		{
			version: 4,
			description: 'Add procedural background items with clone-safe defaults',
			migrate: (project) => {
				if (!project.timeline) return project;
				const patchItems = (items: TimelineItem[]): TimelineItem[] =>
					items.map((item) =>
						item.type === 'background' && !item.background
							? {
									...item,
									background: {
										kind: 'mesh-gradient',
										colors: ['#ff7a18', '#af002d', '#319197', '#1a1a2e'],
										smoothness: 0.55,
										rotation: 0,
										scale: 1,
										offsetX: 0,
										offsetY: 0
									}
								}
							: item
					);
				return {
					...project,
					timeline: {
						...project.timeline,
						items: patchItems(project.timeline.items),
						compositions: project.timeline.compositions?.map((c) => ({
							...c,
							items: patchItems(c.items)
						}))
					}
				};
			}
		}
	],
	[
		5,
		{
			version: 5,
			description: 'Identify the OpenPost project schema family',
			migrate: (project) => ({ ...project, schemaFamily: 'openpost' })
		}
	],
	[
		6,
		{
			version: 6,
			description: 'Store crop keyframes in source pixels',
			migrate: (project) => {
				if (!project.timeline) return project;
				return {
					...project,
					timeline: {
						...project.timeline,
						items: migrateCropKeyframesToPixels(
							project.timeline.items,
							project.metadata.width,
							project.metadata.height
						),
						compositions: project.timeline.compositions?.map((composition) => ({
							...composition,
							items: migrateCropKeyframesToPixels(
								composition.items,
								composition.width,
								composition.height
							)
						}))
					}
				};
			}
		}
	],
	[
		7,
		{
			version: 7,
			description: 'Persist editor color scope and project-owned font semantics',
			migrate: (project) => project
		}
	],
	[
		8,
		{
			version: 8,
			description: 'Support authored shader backgrounds',
			migrate: (project) => project
		}
	],
	[
		9,
		{
			version: 9,
			description: 'Support the complete Paper shader catalogue and authored parameters',
			migrate: (project) => project
		}
	],
	[
		10,
		{
			version: 10,
			description: 'Recover source-less generated Motion solid and gradient layers',
			migrate: (project) => {
				if (!project.timeline?.compositions) return project;
				return {
					...project,
					timeline: {
						...project.timeline,
						compositions: project.timeline.compositions.map((composition) =>
							isLegacyMotionComposition(composition)
								? {
										...composition,
										items: composition.items.map(recoverGeneratedMotionFill)
									}
								: composition
						)
					}
				};
			}
		}
	],
	[
		11,
		{
			version: 11,
			description: 'Persist separate audio ownership for nested sequence clips',
			migrate: (project) => {
				if (!project.timeline) return project;
				return {
					...project,
					timeline: {
						...project.timeline,
						items: persistCompositionAudioOwnership(project.timeline.items),
						compositions: project.timeline.compositions?.map((composition) => ({
							...composition,
							items: persistCompositionAudioOwnership(composition.items)
						}))
					}
				};
			}
		}
	],
	[
		12,
		{
			version: 12,
			description: 'Detach scene-description caption layers into plain subtitles',
			migrate: (project) => {
				if (!project.timeline) return project;
				return {
					...project,
					timeline: {
						...project.timeline,
						items: project.timeline.items.map(detachSceneCaptionLayer),
						compositions: project.timeline.compositions?.map((composition) => ({
							...composition,
							items: composition.items.map(detachSceneCaptionLayer)
						}))
					}
				};
			}
		}
	],
	[
		13,
		{
			version: 13,
			description: 'Convert CSS-filter effects to GPU effects',
			migrate: (project) => ({
				...project,
				timeline: project.timeline && {
					...project.timeline,
					items: migrateLegacyCssEffects(project.timeline.items),
					compositions: project.timeline.compositions?.map((composition) => ({
						...composition,
						items: migrateLegacyCssEffects(composition.items)
					}))
				},
				animationPresets: project.animationPresets?.map((preset) => ({
					...preset,
					effects: convertLegacyCssEffects(preset.effects) ?? []
				}))
			})
		}
	],
	[
		14,
		{
			version: 14,
			description: 'Collapse the Iris and Shape transition variants into one transition each',
			migrate: (project) => {
				if (!project.timeline) return project;
				return {
					...project,
					timeline: {
						...project.timeline,
						transitions: project.timeline.transitions?.map(collapseTransitionVariant),
						compositions: project.timeline.compositions?.map((composition) => ({
							...composition,
							transitions: (composition.transitions ?? []).map(collapseTransitionVariant)
						}))
					}
				};
			}
		}
	],
	[
		15,
		{
			version: 15,
			description: 'Store easing as named curves or custom curves with exact parameters',
			migrate: migrateProjectEasings
		}
	],
	[
		16,
		{
			version: 16,
			description:
				'Open Motion compositions as nested sequences and bake live motion into keyframes',
			migrate: (project) => bakeProjectLiveMotion(openCompositionsAsSequences(project))
		}
	],
	[
		17,
		{
			version: 17,
			description: 'Support optional screen focus, pointer tracks and callouts',
			migrate: (project) => project
		}
	],
	[
		18,
		{
			version: 18,
			description: 'Hold transitions and effects made in the project',
			migrate: (project) => project
		}
	],
	[
		19,
		{
			version: 19,
			description: 'Hold review notes and masks that clip one layer',
			migrate: (project) => project
		}
	]
]);

export function getMigrationsToApply(fromVersion: number, toVersion: number): ProjectMigration[] {
	const migrations: ProjectMigration[] = [];
	for (let version = fromVersion + 1; version <= toVersion; version += 1) {
		const migration = PROJECT_MIGRATIONS.get(version);
		if (!migration) throw new Error(`Missing project migration for schema ${version}`);
		migrations.push(migration);
	}
	return migrations;
}
