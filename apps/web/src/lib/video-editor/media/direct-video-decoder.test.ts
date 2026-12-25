import { describe, expect, it } from 'vitest';
import { EncodedPacket } from 'mediabunny';
import { joinNals } from '../export/avc/bits';
import {
	findLastNeededSequence,
	sanitizeAvcKeyPacket,
	type LookaheadPacketReader
} from './direct-video-decoder';

function metaPacket(sequenceNumber: number, timestamp: number, type: 'key' | 'delta' = 'delta') {
	return new EncodedPacket(new Uint8Array(0), type, timestamp, 1 / 30, sequenceNumber);
}

function makeReader(packets: readonly EncodedPacket[]): LookaheadPacketReader {
	return {
		async getNextPacket(packet) {
			return (
				packets.find((candidate) => candidate.sequenceNumber === packet.sequenceNumber + 1) ?? null
			);
		}
	};
}

describe('direct-video-decoder', () => {
	it('stops immediately with zero overshoot on monotonic streams', async () => {
		const packets = Array.from({ length: 30 }, (_, i) => metaPacket(i, i / 30));
		const reader = makeReader(packets);
		// End after frame 10 (t = 10/30 = 0.3333...); frame 11 (t = 11/30) is past endTimestamp.
		const lastNeeded = await findLastNeededSequence(reader, packets[11]!, 10 / 30 + 0.002);
		expect(lastNeeded).toBe(-1);
	});

	it('includes the reference P-frame and trailing B-frames needed before endTimestamp', async () => {
		// Decode order with 3-frame B-frame group:
		// seq 0: I(0.00), seq 1: P(0.10), seq 2: B(0.033), seq 3: B(0.067),
		// seq 4: P(0.20), seq 5: B(0.133), seq 6: B(0.167),
		// seq 7: P(0.30), seq 8: B(0.233), seq 9: B(0.267)
		const pts = [0.0, 0.1, 0.033, 0.067, 0.2, 0.133, 0.167, 0.3, 0.233, 0.267, 0.4, 0.333, 0.367];
		const packets = pts.map((t, seq) => metaPacket(seq, t, seq === 0 ? 'key' : 'delta'));
		const reader = makeReader(packets);

		// Want frames < 0.170: first past packet is seq 4 P(0.20), followed by B(0.133) & B(0.167).
		expect(await findLastNeededSequence(reader, packets[4]!, 0.17)).toBe(6);
		// Want frames < 0.140: first past packet is seq 4 P(0.20), only B(0.133) at seq 5 is needed.
		expect(await findLastNeededSequence(reader, packets[4]!, 0.14)).toBe(5);
		// Want frames < 0.105: seq 4 P(0.20) and all later packets are >= 0.133 -> stop before seq 4.
		expect(await findLastNeededSequence(reader, packets[4]!, 0.105)).toBe(-1);
	});

	it('leaves clean AVC key packets untouched and strips AUD or reserved NAL units', () => {
		const idr = new Uint8Array([0x65, 0xaa, 0xbb]);
		const clean = joinNals([idr], 4);
		expect(sanitizeAvcKeyPacket(clean, 4)).toBe(clean);

		const aud = new Uint8Array([0x09, 0x10]);
		const reserved = new Uint8Array([0x18, 0x01]); // NAL type 24 (in 20..31)
		const dirty = joinNals([reserved, aud, idr, reserved], 4);
		expect(sanitizeAvcKeyPacket(dirty, 4)).toEqual(clean);
	});

	it('keeps the length size of the file when it rewrites a key packet', () => {
		const dirty = new Uint8Array([0, 2, 0x09, 0x10, 0, 3, 0x65, 0xaa, 0xbb]);
		expect([...sanitizeAvcKeyPacket(dirty, 2)]).toEqual([0, 3, 0x65, 0xaa, 0xbb]);
	});
});
