/** Chooses cameras from sound levels, a steady interval or musical beats. Pure. */

export interface PlannedCut {
	/** Seconds from the start. */
	at: number;
	angleId: string;
}

/** Loudness of one microphone every `LEVEL_STEP_SECONDS`, in dB. Null where it was not recording. */
export interface MicrophoneLevels {
	angleId: string;
	levels: ReadonlyArray<number | null>;
}

export const LEVEL_STEP_SECONDS = 0.1;
/** The voice in front of a microphone has to beat the others by this much. */
const CLEAR_LEAD_DB = 4;
/** Quieter than this under a microphone's own loud speech counts as a pause. */
const SPEECH_RANGE_DB = 18;
/** Someone has to lead this long before the picture follows. */
const LEAD_SECONDS = 0.6;
/** With fewer clear moments than this the cameras heard the same thing. */
const MIN_CLEAR_SHARE = 0.15;

function percentile(values: readonly number[], share: number): number {
	const sorted = values.toSorted((left, right) => left - right);
	return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? -120;
}

function smooth(levels: ReadonlyArray<number | null>): Array<number | null> {
	const reach = 2;
	return levels.map((level, index) => {
		if (level === null) return null;
		let power = 0;
		let count = 0;
		for (let near = index - reach; near <= index + reach; near++) {
			const value = levels[near];
			if (value === null || value === undefined) continue;
			power += 10 ** (value / 10);
			count++;
		}
		return 10 * Math.log10(power / count);
	});
}

/**
 * Follows whoever is clearly louder in their own microphone. Returns null when the microphones
 * are too alike to tell. `wide` takes over while several people talk at once.
 */
export function cutsBySpeaker(
	microphones: readonly MicrophoneLevels[],
	options: { minSeconds: number; wide?: string }
): PlannedCut[] | null {
	const steps = Math.max(0, ...microphones.map(({ levels }) => levels.length));
	const heard = microphones.map(({ angleId, levels }) => {
		const smoothed = smooth(levels);
		// Each microphone is compared with its own loud speech, so gain does not decide.
		const loud = percentile(
			smoothed.filter((level) => level !== null),
			0.95
		);
		return { angleId, relative: smoothed.map((level) => (level === null ? null : level - loud)) };
	});
	/** The clear leader of a step, 'several' when people overlap, null in a pause. */
	const leaders = Array.from({ length: steps }, (_, step) => {
		const ranked = heard
			.flatMap(({ angleId, relative }) => {
				const level = relative[step];
				return level === null || level === undefined ? [] : [{ angleId, level }];
			})
			.toSorted((left, right) => right.level - left.level);
		const [first, second] = ranked;
		if (!first || first.level < -SPEECH_RANGE_DB) return null;
		return !second || first.level - second.level >= CLEAR_LEAD_DB ? first.angleId : 'several';
	});
	const spoken = leaders.filter((leader) => leader !== null);
	const clear = spoken.filter((leader) => leader !== 'several');
	if (clear.length === 0 || clear.length < spoken.length * MIN_CLEAR_SHARE) return null;
	// One microphone leading throughout says nothing about who speaks when.
	if (microphones.length > 1 && new Set(clear).size < 2) return null;

	const leadSteps = Math.round(LEAD_SECONDS / LEVEL_STEP_SECONDS);
	const wideSteps = Math.max(leadSteps * 2, Math.round(options.minSeconds / LEVEL_STEP_SECONDS));
	const minSteps = Math.round(options.minSeconds / LEVEL_STEP_SECONDS);
	const cuts: PlannedCut[] = [];
	let currentAt = 0;
	let candidate: string | null = null;
	let candidateAt = 0;
	let held = 0;
	for (const [step, leader] of leaders.entries()) {
		const target = leader === 'several' ? options.wide : leader;
		if (!target) continue;
		if (target !== candidate) {
			candidate = target;
			candidateAt = step;
			held = 0;
		}
		held++;
		const current = cuts.at(-1)?.angleId;
		if (candidate === current) continue;
		if (held < (leader === 'several' ? wideSteps : leadSteps)) continue;
		if (current && step - currentAt < minSteps) continue;
		// The cut falls where the new voice began, unless the shot before it would be too short.
		const at = current ? Math.max(candidateAt, currentAt + minSteps) : 0;
		cuts.push({ at: at * LEVEL_STEP_SECONDS, angleId: candidate });
		currentAt = at;
	}
	return cuts;
}

/** Goes round the angles, changing at each of `times` that leaves the shot long enough. */
export function cutsInTurn(
	angleIds: readonly string[],
	times: Iterable<number>,
	options: {
		minSeconds: number;
		seconds: number;
		available: (angleId: string, at: number) => boolean;
	}
): PlannedCut[] {
	const cuts: PlannedCut[] = [];
	let turn = 0;
	const add = (at: number) => {
		for (let tried = 0; tried < angleIds.length; tried++) {
			const angleId = angleIds[(turn + tried) % angleIds.length]!;
			if (angleId === cuts.at(-1)?.angleId || !options.available(angleId, at)) continue;
			cuts.push({ at, angleId });
			turn = (turn + tried + 1) % angleIds.length;
			return;
		}
	};
	add(0);
	let last = 0;
	for (const at of times) {
		// The last shot must be long enough too.
		if (at - last < options.minSeconds - 1e-6) continue;
		if (at > options.seconds - options.minSeconds + 1e-6) break;
		add(at);
		last = at;
	}
	return cuts;
}

export function* everySeconds(step: number, seconds: number): Generator<number> {
	for (let at = step; at < seconds; at += step) yield at;
}
