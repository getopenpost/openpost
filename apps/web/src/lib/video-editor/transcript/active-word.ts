interface TimedWord {
	startFrame: number;
	endFrame: number;
}

/**
 * Build a lookup for the first word whose [startFrame, endFrame) contains a
 * frame, matching `words.findIndex(...)` in O(log n). Words in document order
 * are normally sorted by start; out-of-order documents (several caption
 * tracks) fall back to a linear scan.
 */
export function createActiveWordLookup(words: readonly TimedWord[]): (frame: number) => number {
	for (let index = 1; index < words.length; index++) {
		if (words[index]!.startFrame < words[index - 1]!.startFrame) {
			return (frame) =>
				words.findIndex((word) => frame >= word.startFrame && frame < word.endFrame);
		}
	}
	// Running maximum of end frames: the first index whose prefix reaches past
	// `frame` is the first word that can contain it.
	const maxEnd: number[] = [];
	let running = Number.NEGATIVE_INFINITY;
	for (const word of words) {
		running = Math.max(running, word.endFrame);
		maxEnd.push(running);
	}
	return (frame) => {
		let low = 0;
		let high = words.length;
		while (low < high) {
			const middle = (low + high) >>> 1;
			if (maxEnd[middle]! > frame) high = middle;
			else low = middle + 1;
		}
		const candidate = words[low];
		return candidate && candidate.startFrame <= frame && candidate.endFrame > frame ? low : -1;
	};
}
