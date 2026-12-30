/** How far the room lies under a voice, from short stretches of sound. */

const STRETCH_SECONDS = 0.05;
/** The quietest stretches are pauses; the very quietest can be cuts or digital silence. */
const ROOM_SHARE = 0.03;
const SILENT = 1e-11;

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
		for (let index = 0; index < first.length; index++) {
			this.energy += (first[index]! ** 2 + second[index]! ** 2) / 2;
			if (++this.count < this.size) continue;
			this.stretches.push(this.energy / this.size);
			this.energy = 0;
			this.count = 0;
		}
	}

	/** Decibels between the louder half of the sound and the room. Null without enough of both. */
	belowVoiceDb(): number | null {
		const heard = this.stretches
			.filter((level) => level > SILENT)
			.toSorted((left, right) => left - right);
		if (heard.length * STRETCH_SECONDS < 5) return null;
		const louder = heard.slice(Math.floor(heard.length / 2));
		const voice = louder.reduce((sum, level) => sum + level, 0) / louder.length;
		return 10 * Math.log10(voice / heard[Math.floor(heard.length * ROOM_SHARE)]!);
	}
}
