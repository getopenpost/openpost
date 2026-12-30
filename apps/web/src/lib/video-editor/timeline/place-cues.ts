/*
 * Fits a finished graphic to speech: named moments of the file land on the words they belong to.
 * Each part between two moments plays a little slower or faster when that is enough. When the
 * speech takes much longer, the part keeps its pace and its last picture waits for the next word,
 * because slow motion looks like a fault and a graphic that has settled does not. Pure.
 */

/** Slowest pace that still looks like the graphic's own. */
const SLOWEST_RATE = 0.8;
/** Faster than this and nobody can follow it. */
const FASTEST_RATE = 4;
/** A clip cannot stand still, so a wait plays its last pictures at the lowest speed there is. */
const WAIT_RATE = 0.1;
/** Seconds of the file a wait may use before it repeats them. */
const LONGEST_HOLD = 0.3;
/** Shorter waits are not worth a cut. */
const MIN_WAIT_FRAMES = 3;

export interface CuePoint {
	/** Second in the file. */
	seconds: number;
	/** Timeline frame where that second has to be. */
	frame: number;
}

export interface CuePart {
	from: number;
	durationInFrames: number;
	/** Seconds in the file. */
	in: number;
	rate: number;
	/** The last picture of a part, waiting for the next moment. */
	waits: boolean;
}

/** One stretch of the file over exactly the frames it gets. */
function stretch(start: CuePoint, end: CuePoint, fps: number): CuePart[] {
	const frames = end.frame - start.frame;
	const source = end.seconds - start.seconds;
	const whole = { from: start.frame, durationInFrames: frames, in: start.seconds };
	const rate = source / (frames / fps);
	if (rate >= SLOWEST_RATE) return [{ ...whole, rate, waits: false }];
	// The wait uses the last pictures; a long one repeats them, so that the rest keeps its pace.
	const held = source <= LONGEST_HOLD + 1 / fps ? source : LONGEST_HOLD;
	const holdFrames = Math.max(1, Math.floor((held * fps) / WAIT_RATE + 1e-6));
	let waiting = frames - Math.round(((source - held) * fps) / SLOWEST_RATE);
	// A shorter wait leaves more of the file to the moving part.
	if (waiting < holdFrames)
		waiting = Math.round((frames - (source * fps) / SLOWEST_RATE) / (1 - WAIT_RATE / SLOWEST_RATE));
	if (waiting < MIN_WAIT_FRAMES) return [{ ...whole, rate, waits: false }];
	const moving = frames - waiting;
	const parts: CuePart[] = [];
	const waits = Math.ceil(waiting / holdFrames);
	const waitLength = Math.ceil(waiting / waits);
	if (moving > 0) {
		const waitSource = (waitLength / fps) * WAIT_RATE;
		parts.push({
			...whole,
			durationInFrames: moving,
			rate: (source - waitSource) / (moving / fps),
			waits: false
		});
	}
	for (let done = 0; done < waiting; done += waitLength) {
		const durationInFrames = Math.min(waitLength, waiting - done);
		parts.push({
			from: start.frame + moving + done,
			durationInFrames,
			in: moving + done === 0 ? start.seconds : end.seconds - (durationInFrames / fps) * WAIT_RATE,
			rate: WAIT_RATE,
			waits: true
		});
	}
	return parts;
}

export function cueParts(input: {
	/** In the order of the file. */
	cues: readonly CuePoint[];
	/** The seconds of the file that may play. */
	in: number;
	out: number;
	/** Timeline frames to fill. Without them the file plays at its own pace before and after the cues. */
	range?: { from: number; to: number };
	fps: number;
}): { ok: true; parts: CuePart[] } | { ok: false; message: string } {
	const { cues, range, fps } = input;
	const fail = (message: string) => ({ ok: false as const, message });
	for (const [index, cue] of cues.entries()) {
		const previous = cues[index - 1];
		if (cue.seconds < input.in || cue.seconds >= input.out)
			return fail(
				`cue ${cue.seconds}s is not in the part that plays, ${input.in}s to ${input.out}s`
			);
		if (range && (cue.frame < range.from || cue.frame >= range.to))
			return fail(`the word of cue ${cue.seconds}s is not among words`);
		if (!previous) continue;
		if (cue.seconds <= previous.seconds || cue.frame <= previous.frame)
			return fail(
				`cue ${cue.seconds}s must come after cue ${previous.seconds}s, and so must its word`
			);
		if ((cue.seconds - previous.seconds) * fps > (cue.frame - previous.frame) * FASTEST_RATE)
			return fail(
				`the words of cues ${previous.seconds}s and ${cue.seconds}s are too close together to follow; leave one out`
			);
	}
	const points = [...cues];
	const first = cues[0];
	if (range && (!first || first.frame > range.from))
		points.unshift({ seconds: input.in, frame: range.from });
	else if (!range && first) {
		const lead = Math.min(first.frame, Math.round((first.seconds - input.in) * fps));
		if (lead > 0)
			points.unshift({ seconds: first.seconds - lead / fps, frame: first.frame - lead });
	}
	const last = points.at(-1);
	if (!last) return fail('cues needs at least one moment');
	const parts = points.slice(1).flatMap((point, index) => stretch(points[index]!, point, fps));

	// After the last cue the file plays on, and stops with the words or waits for their end.
	const left = Math.max(1, Math.floor((input.out - last.seconds) * fps + 1e-6));
	const room = range ? range.to - last.frame : left;
	return {
		ok: true,
		parts: [
			...parts,
			...(room > left
				? stretch(last, { seconds: input.out, frame: range!.to }, fps)
				: [{ from: last.frame, durationInFrames: room, in: last.seconds, rate: 1, waits: false }])
		]
	};
}
