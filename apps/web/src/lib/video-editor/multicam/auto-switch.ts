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

export interface SpeakerSwitchOptions {
	minSeconds: number;
	wide?: string;
	/** Seconds a new speaker must clearly lead before cutting to them (default 0.6). */
	leadSeconds?: number;
	/** Seconds of overlapping speech before cutting to wide (default max(0.8, minSeconds * 0.5)). */
	overlapSeconds?: number;
	/** Seconds of silence (nobody speaking) before cutting to wide (default max(1.5, minSeconds)). */
	silenceSeconds?: number;
}

export const LEVEL_STEP_SECONDS = 0.1;
/** The voice in front of a microphone has to beat the others by this much. */
const CLEAR_LEAD_DB = 4;
/** Quieter than this under a microphone's own loud speech counts as a pause. */
const SPEECH_RANGE_DB = 18;
/** Absolute floor below which a track is treated as silent regardless of its own 95th percentile. */
const ABSOLUTE_SPEECH_FLOOR_DB = -55;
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
 * Follows whoever is clearly louder in their own microphone or channel. Returns null when
 * everyone shares one microphone or the tracks are too alike to tell. `wide` takes over when
 * several people talk at once or when nobody talks for the silence hold time.
 */
export function cutsBySpeaker(
	microphones: readonly MicrophoneLevels[],
	options: SpeakerSwitchOptions
): PlannedCut[] | null {
	if (microphones.length < 2) return null;
	const steps = Math.max(0, ...microphones.map(({ levels }) => levels.length));
	if (steps === 0) return null;

	const heard = microphones.map(({ angleId, levels }) => {
		const smoothed = smooth(levels);
		const finite = smoothed.filter((level): level is number => level !== null);
		// Each microphone is compared with its own loud speech, clamped above silence so a muted
		// track never normalizes to 0 dB and pretends to be speaking.
		const loud = Math.max(ABSOLUTE_SPEECH_FLOOR_DB, percentile(finite, 0.95));
		return {
			angleId,
			relative: smoothed.map((level) =>
				level === null || level < ABSOLUTE_SPEECH_FLOOR_DB ? null : level - loud
			)
		};
	});

	/** The clear leader of a step, 'several' when people overlap, 'silence' when nobody talks. */
	const leaders: Array<string | 'several' | 'silence'> = Array.from(
		{ length: steps },
		(_, step) => {
			const ranked = heard
				.flatMap(({ angleId, relative }) => {
					const level = relative[step];
					return level === null || level === undefined ? [] : [{ angleId, level }];
				})
				.toSorted((left, right) => right.level - left.level);
			const [first, second] = ranked;
			if (!first || first.level < -SPEECH_RANGE_DB) return 'silence';
			if (!second || second.level < -SPEECH_RANGE_DB) return first.angleId;
			return first.level - second.level >= CLEAR_LEAD_DB ? first.angleId : 'several';
		}
	);

	const spoken = leaders.filter((leader) => leader !== 'silence');
	const clear = spoken.filter((leader) => leader !== 'several');
	if (clear.length === 0 || clear.length < spoken.length * MIN_CLEAR_SHARE) return null;
	// One microphone leading throughout says nothing about who speaks when.
	if (new Set(clear).size < 2) return null;

	const leadSteps = Math.max(
		1,
		Math.round((options.leadSeconds ?? LEAD_SECONDS) / LEVEL_STEP_SECONDS)
	);
	const minSteps = Math.max(1, Math.round(options.minSeconds / LEVEL_STEP_SECONDS));
	const overlapSteps = Math.max(
		leadSteps,
		Math.round(
			(options.overlapSeconds ?? Math.min(Math.max(0.8, options.minSeconds * 0.5), 1.5)) /
				LEVEL_STEP_SECONDS
		)
	);
	const silenceSteps = Math.max(
		leadSteps * 2,
		Math.round((options.silenceSeconds ?? Math.max(1.5, options.minSeconds)) / LEVEL_STEP_SECONDS)
	);
	// Leave a brief natural breath after speech ends before cutting to the wide shot.
	const silenceCutDelaySteps = Math.min(
		Math.round(0.4 / LEVEL_STEP_SECONDS),
		Math.floor(silenceSteps / 2)
	);

	const cuts: PlannedCut[] = [];
	let currentAt = 0;
	let candidate: string | null = null;
	let candidateKind: 'speaker' | 'several' | 'silence' = 'speaker';
	let candidateAt = 0;
	let held = 0;

	for (const [step, leader] of leaders.entries()) {
		const kind = leader === 'several' ? 'several' : leader === 'silence' ? 'silence' : 'speaker';
		const target = kind === 'speaker' ? leader : (options.wide ?? null);
		if (!target) continue;

		if (target !== candidate || kind !== candidateKind) {
			candidate = target;
			candidateKind = kind;
			candidateAt = step;
			held = 0;
		}
		held++;

		const current = cuts.at(-1)?.angleId;
		if (candidate === current) continue;

		const requiredHold =
			kind === 'silence' ? silenceSteps : kind === 'several' ? overlapSteps : leadSteps;
		if (held < requiredHold) continue;
		if (current && step - currentAt < minSteps) continue;

		// Place speaker cuts where the new voice began; place silence cuts after a brief breath.
		const desiredAt = kind === 'silence' ? candidateAt + silenceCutDelaySteps : candidateAt;
		const at = current ? Math.max(desiredAt, currentAt + minSteps) : 0;
		if (at >= steps) continue;
		cuts.push({ at: Math.round(at * LEVEL_STEP_SECONDS * 1000) / 1000, angleId: candidate });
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
