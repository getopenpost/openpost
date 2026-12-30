/** How far the room lies under a voice, from short stretches of sound. */

const STRETCH_SECONDS = 0.05;
/** The quietest stretches are pauses; the very quietest can be cuts or digital silence. */
const ROOM_SHARE = 0.03;
const SILENT = 1e-11;

/** Decibels between the louder half of the sound and the room from 50 ms block energies. */
export function roomBelowVoiceDbFromBlocks(
	blocks: readonly number[] | Float64Array
): number | null {
	const heard: number[] = [];
	for (let i = 0; i < blocks.length; i++) {
		const level = blocks[i]!;
		if (level > SILENT) heard.push(level);
	}
	if (heard.length * STRETCH_SECONDS < 5) return null;
	heard.sort((left, right) => left - right);
	const halfStart = Math.floor(heard.length / 2);
	let voiceSum = 0;
	for (let i = halfStart; i < heard.length; i++) voiceSum += heard[i]!;
	const voice = voiceSum / (heard.length - halfStart);
	return 10 * Math.log10(voice / heard[Math.floor(heard.length * ROOM_SHARE)]!);
}

export class RoomMeter {
	private readonly stretches: number[] = [];
	private readonly size: number;
	private energy = 0;
	private count = 0;

	constructor(sampleRate: number) {
		this.size = Math.round(sampleRate * STRETCH_SECONDS);
	}

	push(channels: readonly Float32Array[]): void {
		const first = channels[0];
		if (!first) return;
		const second = channels[1] ?? first;
		const len = first.length;
		let energy = this.energy;
		let count = this.count;
		const size = this.size;
		for (let index = 0; index < len; index++) {
			const a = first[index]!;
			const b = second[index]!;
			energy += (a * a + b * b) * 0.5;
			if (++count < size) continue;
			this.stretches.push(energy / size);
			energy = 0;
			count = 0;
		}
		this.energy = energy;
		this.count = count;
	}

	/** Completed 50 ms mean-square block energies collected so far. */
	blockEnergies(): readonly number[] {
		return this.stretches;
	}

	/** Reset collected blocks while keeping the configured block size. */
	reset(): void {
		this.stretches.length = 0;
		this.energy = 0;
		this.count = 0;
	}

	/** Decibels between the louder half of the sound and the room. Null without enough of both. */
	belowVoiceDb(): number | null {
		return roomBelowVoiceDbFromBlocks(this.stretches);
	}
}
