/** Decides which angles may play while the program plays. The others refresh as stills. */

export interface AngleLoad {
	id: string;
	/** Decoded pixels per second. */
	pixelRate: number;
}

/** Four 1080p angles at 30 frames per second on a small machine, twice that on a bigger one. */
export function decodeBudget(cores: number): number {
	const fullHd = 1920 * 1080 * 30;
	return fullHd * (cores >= 8 ? 8 : 4);
}

/** Takes angles in order until the budget is used. `behind` lists those that could not keep up. */
export function liveAngles(
	angles: readonly AngleLoad[],
	budget: number,
	behind: ReadonlySet<string>
): Set<string> {
	const live = new Set<string>();
	let used = 0;
	for (const { id, pixelRate } of angles) {
		if (behind.has(id) || used + pixelRate > budget) continue;
		used += pixelRate;
		live.add(id);
	}
	return live;
}
