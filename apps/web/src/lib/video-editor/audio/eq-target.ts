/**
 * One EQ editing model for clip, track and master EQ, so the inspector, the
 * mixer and the EQ window edit any of them through the same component.
 *
 * Reads return the shown settings (the first clip of a multi-selection) and
 * whether the targets differ. Writes go through one gesture: live writes
 * without history, one undo entry and one autosave on commit.
 */
import type { TimelineItem } from '../project/types';
import { createPropertyGesture } from '../timeline/actions/property-gesture';
import type { TimelineCommand } from '../timeline/commands/types';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { areAudioEqStagesEqual, getAudioEqSettings, resolveAudioEqSettings } from './audio-eq';
import { buildTimelineEqPatchFromSettings } from './audio-eq-ui';
import type { AudioEqSettings, ResolvedAudioEqSettings } from './types';

export type EqTarget =
	| { kind: 'clip'; itemIds: readonly string[] }
	| { kind: 'track'; trackId: string }
	| { kind: 'master' };

export interface EqTargetState {
	/** False when the target no longer exists (deleted clip or track). */
	exists: boolean;
	settings: ResolvedAudioEqSettings;
	/** Null when a multi-selection mixes on and bypassed. */
	enabled: boolean | null;
	/** Clips of a multi-selection have different curves. */
	mixed: boolean;
	locked: boolean;
}

function clips(target: Extract<EqTarget, { kind: 'clip' }>): TimelineItem[] {
	return target.itemIds
		.map((id) => timelineStore.itemById.get(id))
		.filter((item): item is TimelineItem => item !== undefined);
}

function rawSettings(target: EqTarget): AudioEqSettings[] {
	if (target.kind === 'master') return [timelineStore.busAudioEq ?? {}];
	if (target.kind === 'track') {
		const track = timelineStore.tracks.find((candidate) => candidate.id === target.trackId);
		return track ? [track.audioEq ?? {}] : [];
	}
	return clips(target).map(getAudioEqSettings);
}

export function readEqTarget(target: EqTarget): EqTargetState {
	const raw = rawSettings(target);
	const resolved = raw.map((settings) => resolveAudioEqSettings(settings));
	const first = resolved[0] ?? resolveAudioEqSettings({});
	const states = raw.map((settings) => settings.enabled !== false);
	return {
		exists: raw.length > 0,
		settings: first,
		enabled: states.every(Boolean) ? true : states.every((state) => !state) ? false : null,
		mixed: resolved.slice(1).some((other) => !areAudioEqStagesEqual([first], [other])),
		locked:
			target.kind === 'clip'
				? clips(target).some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
				: target.kind === 'track' && isTrackEffectivelyLocked(target.trackId, timelineStore.tracks)
	};
}

/** Writes `patch` to every target without history. */
function writeEqTarget(target: EqTarget, patch: Partial<AudioEqSettings>): void {
	if (target.kind === 'master') {
		timelineStore._setBusAudioEq({ ...timelineStore.busAudioEq, ...patch });
		return;
	}
	if (target.kind === 'track') {
		timelineStore._setTracks(
			timelineStore.tracks.map((track) =>
				track.id === target.trackId ? { ...track, audioEq: { ...track.audioEq, ...patch } } : track
			)
		);
		return;
	}
	const timelinePatch = buildTimelineEqPatchFromSettings(patch);
	const updates = clips(target).map((item) => ({
		id: item.id,
		patch: timelinePatch
	}));
	if (updates.length > 0) timelineStore._updateItems(updates);
}

export function eqTargetsEqual(left: EqTarget | null, right: EqTarget | null): boolean {
	if (!left || !right || left.kind !== right.kind) return left === right;
	if (left.kind === 'master') return true;
	if (left.kind === 'track') return right.kind === 'track' && left.trackId === right.trackId;
	return (
		right.kind === 'clip' &&
		left.itemIds.length === right.itemIds.length &&
		left.itemIds.every((id, index) => right.itemIds[index] === id)
	);
}

/**
 * One gesture per drag, typed value, preset or toggle. `begin` snapshots,
 * `live` previews, `commit` writes the final patch with one undo entry.
 */
export function createEqTargetGesture(target: () => EqTarget, onedit: () => void) {
	let pending: Partial<AudioEqSettings> = {};
	const gesture = createPropertyGesture({
		enabled: () => {
			const state = readEqTarget(target());
			return state.exists && !state.locked;
		},
		command: (): TimelineCommand => {
			const current = target();
			if (current.kind === 'clip') {
				return {
					type: 'UPDATE_CLIP_AUDIO_EQ',
					payload: { ids: [...current.itemIds] }
				};
			}
			if (current.kind === 'track') {
				return {
					type: 'UPDATE_TRACK_EQ',
					payload: { trackId: current.trackId }
				};
			}
			return { type: 'UPDATE_MASTER_EQ' };
		},
		write: () => writeEqTarget(target(), pending),
		onedit
	});
	return {
		begin(): void {
			gesture.onbegin?.();
		},
		live(patch: Partial<AudioEqSettings>): void {
			pending = patch;
			gesture.oninput?.(0);
		},
		commit(patch: Partial<AudioEqSettings>): void {
			pending = patch;
			gesture.oncommit(0);
		},
		cancel(): void {
			gesture.oncancel?.();
		}
	};
}
