/** Reusable sequence registry and active-timeline swapping. */

import type {
	ProjectResolution,
	ProjectTimeline,
	SubComposition,
	TimelineItem,
	TimelineTransition
} from '../project/types';
import { createEmptyTimeline } from '../project/defaults';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { snapshotTimelineState } from '../timeline/utils/state-snapshot.svelte';
import { sanitizeCompositionControlSchema } from './composition-controls';

export interface SequenceRegistrySnapshot {
	compositions: SubComposition[];
	topLevelSequenceIds: string[];
	rootTimeline: ProjectTimeline;
	rootResolution: ProjectResolution;
	sequenceViewById: Record<string, SequenceViewState>;
}

interface SequenceViewState {
	currentFrame: number;
	zoomLevel: number;
	scrollPosition: number;
}

// Store registry collections as raw immutable values so snapshots share them
// in O(1) instead of deep-cloning every item in rootTimeline on every edit.
let compositions = $state.raw<SubComposition[]>([]);
let topLevelSequenceIds = $state.raw<string[]>([]);
let activeSequenceId = $state.raw<string | null>(null);
let activeTimelineRevision = $state.raw(0);
let rootTimeline = $state.raw<ProjectTimeline>(createEmptyTimeline());
let rootResolution = $state.raw<ProjectResolution>({ width: 1920, height: 1080, fps: 30 });
let sequenceViewById = $state.raw<Record<string, SequenceViewState>>({});

let indexedCompositions: SubComposition[] | null = null;
let compositionIndex = new Map<string, SubComposition>();

function compositionsById(): Map<string, SubComposition> {
	if (compositions !== indexedCompositions) {
		indexedCompositions = compositions;
		compositionIndex = new Map(compositions.map((composition) => [composition.id, composition]));
	}
	return compositionIndex;
}

function copy<T>(value: T): T {
	return snapshotTimelineState(value);
}

function equal<T>(left: T, right: T): boolean {
	if (left === right) return true;
	return JSON.stringify(left) === JSON.stringify(right);
}

function activeTimelineSnapshot(): ProjectTimeline {
	return {
		tracks: timelineStore.tracks,
		items: timelineStore.items,
		transitions: transitionsStore.list,
		currentFrame: timelineStore.currentFrame,
		zoomLevel: timelineStore.zoomLevel,
		scrollPosition: timelineStore.scrollPosition,
		inPoint: timelineStore.inPoint ?? undefined,
		outPoint: timelineStore.outPoint ?? undefined,
		markers: timelineStore.markers,
		pointerTracks: timelineStore.pointerTracks,
		masterVolumeDb: timelineStore.masterVolumeDb,
		masterMuted: timelineStore.masterMuted,
		busAudioEq: timelineStore.busAudioEq ? { ...timelineStore.busAudioEq } : undefined
	};
}

function applyTimeline(timeline: ProjectTimeline, fps: number): void {
	transitionsStore.setAll(timeline.transitions ?? []);
	timelineStore.setAll({
		items: timeline.items,
		tracks: timeline.tracks,
		currentFrame: timeline.currentFrame ?? 0,
		fps,
		inPoint: timeline.inPoint ?? null,
		outPoint: timeline.outPoint ?? null,
		markers: timeline.markers ?? [],
		zoomLevel: timeline.zoomLevel ?? 1,
		scrollPosition: timeline.scrollPosition ?? 0,
		pointerTracks: timeline.pointerTracks ?? [],
		masterVolumeDb: timeline.masterVolumeDb ?? 0,
		masterMuted: timeline.masterMuted ?? false,
		busAudioEq: timeline.busAudioEq ? { ...timeline.busAudioEq } : undefined
	});
}

function sequenceTimeline(composition: SubComposition, view?: SequenceViewState): ProjectTimeline {
	return {
		items: composition.items,
		tracks: composition.tracks,
		transitions: composition.transitions,
		markers: composition.markers,
		inPoint: composition.inPoint ?? undefined,
		outPoint: composition.outPoint ?? undefined,
		currentFrame: view?.currentFrame ?? 0,
		zoomLevel: view?.zoomLevel ?? 1,
		scrollPosition: view?.scrollPosition ?? 0,
		pointerTracks: composition.pointerTracks ?? [],
		masterVolumeDb: composition.masterVolumeDb ?? 0,
		masterMuted: composition.masterMuted ?? false,
		busAudioEq: composition.busAudioEq ? { ...composition.busAudioEq } : undefined
	};
}

function removeCompositionReferences<
	T extends { items: TimelineItem[]; transitions?: TimelineTransition[] }
>(timeline: T, compositionId: string): T {
	const removedIds = new Set(
		timeline.items.filter((item) => item.compositionId === compositionId).map((item) => item.id)
	);
	if (removedIds.size === 0) return timeline;
	return {
		...timeline,
		items: timeline.items.filter((item) => !removedIds.has(item.id)),
		transitions: (timeline.transitions ?? []).filter(
			(transition) => !removedIds.has(transition.fromItemId) && !removedIds.has(transition.toItemId)
		)
	};
}

function flushActive(): void {
	const snapshot = activeTimelineSnapshot();
	if (activeSequenceId === null) {
		rootTimeline = snapshot;
		return;
	}
	const index = compositions.findIndex((composition) => composition.id === activeSequenceId);
	if (index < 0) return;
	const current = compositions[index]!;
	const compositionControls = sanitizeCompositionControlSchema(
		current.compositionControls,
		snapshot.items
	);
	const nextView: SequenceViewState = {
		currentFrame: timelineStore.currentFrame,
		zoomLevel: timelineStore.zoomLevel,
		scrollPosition: timelineStore.scrollPosition
	};
	const existingView = sequenceViewById[activeSequenceId];
	if (
		!existingView ||
		existingView.currentFrame !== nextView.currentFrame ||
		existingView.zoomLevel !== nextView.zoomLevel ||
		existingView.scrollPosition !== nextView.scrollPosition
	) {
		sequenceViewById = { ...sequenceViewById, [activeSequenceId]: nextView };
	}
	const nextComposition: SubComposition = {
		...current,
		compositionControls,
		items: snapshot.items,
		tracks: snapshot.tracks,
		transitions: snapshot.transitions ?? [],
		markers: snapshot.markers,
		inPoint: snapshot.inPoint ?? null,
		outPoint: snapshot.outPoint ?? null,
		pointerTracks: snapshot.pointerTracks,
		masterVolumeDb: snapshot.masterVolumeDb,
		masterMuted: snapshot.masterMuted,
		busAudioEq: snapshot.busAudioEq ? { ...snapshot.busAudioEq } : undefined,
		durationInFrames: snapshot.items.reduce(
			(max, item) => Math.max(max, item.from + item.durationInFrames),
			0
		)
	};
	if (!equal(current, nextComposition)) {
		compositions = compositions.map((composition, currentIndex) =>
			currentIndex === index ? nextComposition : composition
		);
	}
}

export const sequenceStore = {
	get compositions(): SubComposition[] {
		return compositions;
	},
	get compositionById(): ReadonlyMap<string, SubComposition> {
		return compositionsById();
	},
	get topLevelSequenceIds(): string[] {
		return topLevelSequenceIds;
	},
	get activeSequenceId(): string | null {
		return activeSequenceId;
	},
	/**
	 * Identity for stateful views bound to the active timeline document.
	 * A sequence switch is a session boundary even when item ids overlap.
	 */
	get activeTimelineKey(): string {
		return `${activeSequenceId ?? 'root'}:${activeTimelineRevision}`;
	},
	get activeSequence(): SubComposition | undefined {
		return activeSequenceId ? compositionsById().get(activeSequenceId) : undefined;
	},
	get rootResolution(): ProjectResolution {
		return rootResolution;
	},
	get activeWidth(): number {
		return sequenceStore.activeSequence?.width ?? rootResolution.width;
	},
	get activeHeight(): number {
		return sequenceStore.activeSequence?.height ?? rootResolution.height;
	},
	get activeDurationInFrames(): number {
		return timelineStore.maxItemEndFrame;
	},
	_setRootResolution(resolution: ProjectResolution): void {
		rootResolution = { ...resolution };
	},
	updateRootResolution(patch: Partial<ProjectResolution>): boolean {
		if (activeSequenceId !== null) return false;
		const next = { ...rootResolution, ...copy(patch) };
		if (equal(next, rootResolution)) return false;
		rootResolution = next;
		return true;
	},
	load(timeline: ProjectTimeline, nextRootResolution: ProjectResolution): void {
		compositions = (timeline.compositions ?? []).map((composition) => {
			const compositionControls = sanitizeCompositionControlSchema(
				composition.compositionControls,
				composition.items
			);
			return { ...composition, compositionControls };
		});
		const validIds = new Set(compositions.map((composition) => composition.id));
		topLevelSequenceIds = [
			...new Set((timeline.topLevelSequenceIds ?? []).filter((id) => validIds.has(id)))
		];
		activeSequenceId = null;
		sequenceViewById = {};
		rootResolution = { ...nextRootResolution };
		rootTimeline = {
			...timeline,
			compositions: undefined,
			topLevelSequenceIds: undefined
		};
		applyTimeline(rootTimeline, nextRootResolution.fps);
		activeTimelineRevision += 1;
	},
	switchTo(sequenceId: string | null): boolean {
		if (sequenceId === activeSequenceId) return true;
		const target = sequenceId ? compositionsById().get(sequenceId) : undefined;
		if (sequenceId && !target) return false;
		flushActive();
		if (target) applyTimeline(sequenceTimeline(target, sequenceViewById[target.id]), target.fps);
		else applyTimeline(rootTimeline, rootResolution.fps);
		activeSequenceId = sequenceId;
		activeTimelineRevision += 1;
		return true;
	},
	flushActive,
	projectTimeline(): ProjectTimeline {
		flushActive();
		return {
			...rootTimeline,
			compositions,
			topLevelSequenceIds
		};
	},
	addComposition(composition: SubComposition, promoteToTab = false): void {
		compositions = [...compositions, copy(composition)];
		if (promoteToTab && !topLevelSequenceIds.includes(composition.id)) {
			topLevelSequenceIds = [...topLevelSequenceIds, composition.id];
		}
	},
	updateComposition(id: string, patch: Partial<Omit<SubComposition, 'id'>>): boolean {
		const index = compositions.findIndex((composition) => composition.id === id);
		if (index < 0) return false;
		compositions = compositions.map((composition, currentIndex) =>
			currentIndex === index ? { ...composition, ...copy(patch) } : composition
		);
		return true;
	},
	deleteCompositionAndReferences(id: string): boolean {
		if (!compositions.some((composition) => composition.id === id)) return false;
		flushActive();
		rootTimeline = removeCompositionReferences(rootTimeline, id);
		compositions = compositions
			.filter((composition) => composition.id !== id)
			.map((composition) => {
				const sanitized = removeCompositionReferences(composition, id);
				return {
					...sanitized,
					durationInFrames: sanitized.items.reduce(
						(max, item) => Math.max(max, item.from + item.durationInFrames),
						0
					)
				};
			});
		topLevelSequenceIds = topLevelSequenceIds.filter((sequenceId) => sequenceId !== id);
		if (id in sequenceViewById) {
			const nextViews = { ...sequenceViewById };
			delete nextViews[id];
			sequenceViewById = nextViews;
		}
		if (activeSequenceId === id) activeSequenceId = null;
		const active = activeSequenceId ? compositionsById().get(activeSequenceId) : undefined;
		if (active) {
			applyTimeline(sequenceTimeline(active, sequenceViewById[active.id]), active.fps);
		} else {
			applyTimeline(rootTimeline, rootResolution.fps);
		}
		activeTimelineRevision += 1;
		return true;
	},
	promoteToTab(id: string): boolean {
		if (!compositions.some((composition) => composition.id === id)) return false;
		if (!topLevelSequenceIds.includes(id)) {
			topLevelSequenceIds = [...topLevelSequenceIds, id];
		}
		return true;
	},
	closeTab(id: string): void {
		topLevelSequenceIds = topLevelSequenceIds.filter((sequenceId) => sequenceId !== id);
	},
	reorderTabs(fromIndex: number, toIndex: number): boolean {
		if (
			fromIndex < 0 ||
			toIndex < 0 ||
			fromIndex >= topLevelSequenceIds.length ||
			toIndex >= topLevelSequenceIds.length ||
			fromIndex === toIndex
		)
			return false;
		const next = [...topLevelSequenceIds];
		const [moved] = next.splice(fromIndex, 1);
		next.splice(toIndex, 0, moved!);
		topLevelSequenceIds = next;
		return true;
	},
	snapshotRegistry(): SequenceRegistrySnapshot {
		return {
			compositions,
			topLevelSequenceIds,
			rootTimeline,
			rootResolution,
			sequenceViewById
		};
	},
	restoreRegistry(snapshot: SequenceRegistrySnapshot): void {
		compositions = snapshot.compositions;
		topLevelSequenceIds = snapshot.topLevelSequenceIds;
		rootTimeline = snapshot.rootTimeline;
		rootResolution = snapshot.rootResolution;
		sequenceViewById = snapshot.sequenceViewById;
	},
	applyRegistryDelta(
		fromSnapshot: SequenceRegistrySnapshot,
		toSnapshot: SequenceRegistrySnapshot
	): void {
		if (
			fromSnapshot === toSnapshot ||
			(fromSnapshot.compositions === toSnapshot.compositions &&
				fromSnapshot.topLevelSequenceIds === toSnapshot.topLevelSequenceIds &&
				fromSnapshot.rootTimeline === toSnapshot.rootTimeline &&
				fromSnapshot.rootResolution === toSnapshot.rootResolution &&
				fromSnapshot.sequenceViewById === toSnapshot.sequenceViewById)
		) {
			return;
		}
		if (fromSnapshot.compositions !== toSnapshot.compositions) {
			const currentById = new Map(compositions.map((composition) => [composition.id, composition]));
			const fromById = new Map(
				fromSnapshot.compositions.map((composition) => [composition.id, composition])
			);
			const toById = new Map(
				toSnapshot.compositions.map((composition) => [composition.id, composition])
			);
			const allIds = new Set([...fromById.keys(), ...toById.keys()]);
			for (const id of allIds) {
				const current = currentById.get(id);
				const from = fromById.get(id);
				const to = toById.get(id);
				if (equal(from, to)) continue;
				if (!to) {
					if (equal(current, from)) currentById.delete(id);
					continue;
				}
				if (!from) {
					if (!current) currentById.set(id, to);
					continue;
				}
				if (equal(current, from)) currentById.set(id, to);
			}
			const orderedIds = [
				...toSnapshot.compositions.map((composition) => composition.id),
				...compositions.map((composition) => composition.id)
			].filter((id, index, ids) => ids.indexOf(id) === index && currentById.has(id));
			compositions = orderedIds.map((id) => currentById.get(id)!);
		}

		if (fromSnapshot.topLevelSequenceIds !== toSnapshot.topLevelSequenceIds) {
			const currentById = compositionsById();
			const removedTabs = new Set(
				fromSnapshot.topLevelSequenceIds.filter(
					(id) => !toSnapshot.topLevelSequenceIds.includes(id)
				)
			);
			const addedTabs = toSnapshot.topLevelSequenceIds.filter(
				(id) => !fromSnapshot.topLevelSequenceIds.includes(id)
			);
			let nextTabs = topLevelSequenceIds.filter((id) => !removedTabs.has(id));
			for (const id of addedTabs) {
				if (currentById.has(id) && !nextTabs.includes(id)) {
					nextTabs = [...nextTabs, id];
				}
			}
			topLevelSequenceIds = [...toSnapshot.topLevelSequenceIds, ...nextTabs].filter(
				(id, index, ids) =>
					ids.indexOf(id) === index && currentById.has(id) && nextTabs.includes(id)
			);
		}

		if (
			fromSnapshot.rootTimeline !== toSnapshot.rootTimeline &&
			equal(rootTimeline, fromSnapshot.rootTimeline)
		) {
			rootTimeline = toSnapshot.rootTimeline;
		}
		if (
			fromSnapshot.rootResolution !== toSnapshot.rootResolution &&
			equal(rootResolution, fromSnapshot.rootResolution)
		) {
			rootResolution = toSnapshot.rootResolution;
		}
		if (fromSnapshot.sequenceViewById !== toSnapshot.sequenceViewById) {
			const viewIds = new Set([
				...Object.keys(fromSnapshot.sequenceViewById),
				...Object.keys(toSnapshot.sequenceViewById)
			]);
			let nextViews: Record<string, SequenceViewState> | null = null;
			for (const id of viewIds) {
				const current = sequenceViewById[id];
				const from = fromSnapshot.sequenceViewById[id];
				const to = toSnapshot.sequenceViewById[id];
				if (!equal(current, from)) continue;
				if (!nextViews) nextViews = { ...sequenceViewById };
				if (to) nextViews[id] = to;
				else delete nextViews[id];
			}
			if (nextViews) sequenceViewById = nextViews;
		}
	},
	reset(): void {
		compositions = [];
		topLevelSequenceIds = [];
		activeSequenceId = null;
		activeTimelineRevision = 0;
		rootTimeline = createEmptyTimeline();
		rootResolution = { width: 1920, height: 1080, fps: 30 };
		sequenceViewById = {};
	}
};
