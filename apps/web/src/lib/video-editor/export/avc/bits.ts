/**
 * Bit level reading and writing of H.264 NAL units.
 *
 * An RBSP here always includes the NAL header byte, so byte 0 is the header and bit 8 is the first
 * syntax element.
 */

export class BitReader {
	readonly bytes: Uint8Array;
	/** Next bit to read. */
	position: number;

	constructor(bytes: Uint8Array, position = 0) {
		this.bytes = bytes;
		this.position = position;
	}

	/** Unsigned value of `bits` (0..32) bits. */
	u(bits: number): number {
		const bytes = this.bytes;
		let position = this.position;
		if (position + bits > bytes.length * 8) throw new RangeError('Read past the end of the data.');
		this.position = position + bits;
		let value = 0;
		while (bits > 0) {
			const free = 8 - (position & 7);
			const take = bits < free ? bits : free;
			const part = (bytes[position >> 3]! >> (free - take)) & ((1 << take) - 1);
			value = ((value << take) | part) >>> 0;
			position += take;
			bits -= take;
		}
		return value;
	}

	flag(): boolean {
		return this.u(1) === 1;
	}

	ue(): number {
		let zeros = 0;
		while (this.u(1) === 0) {
			if (++zeros > 32) throw new RangeError('Invalid Exp-Golomb code.');
		}
		return zeros === 0 ? 0 : 2 ** zeros - 1 + this.u(zeros);
	}

	se(): number {
		const code = this.ue();
		return code & 1 ? (code + 1) / 2 : -(code / 2) || 0;
	}

	moreRbspData(): boolean {
		return this.position < rbspStopBit(this.bytes);
	}
}

/** Length of the Exp-Golomb code ue(value), for values below 2 ** 32 - 1. */
export function ueLength(value: number): number {
	return 63 - 2 * Math.clz32(value + 1);
}

/** Bit position of rbsp_stop_one_bit: the last set bit. 0 when there is none. */
export function rbspStopBit(rbsp: Uint8Array): number {
	let last = rbsp.length - 1;
	while (last >= 0 && rbsp[last] === 0) last--;
	if (last < 0) return 0;
	const byte = rbsp[last]!;
	return last * 8 + 7 - (31 - Math.clz32(byte & -byte));
}

export class BitWriter {
	private buffer: Uint8Array;
	private end = 0;

	constructor(capacity = 1024) {
		this.buffer = new Uint8Array(Math.max(16, capacity));
	}

	/** Bits written so far. */
	get position(): number {
		return this.end;
	}

	/** Start again, keeping the memory. Views from `bytes()` become invalid. */
	reset(): void {
		this.end = 0;
	}

	private reserve(bits: number): void {
		const needed = (this.end + bits + 7) >> 3;
		if (needed <= this.buffer.length) return;
		const grown = new Uint8Array(Math.max(needed, this.buffer.length * 2));
		grown.set(this.buffer.subarray(0, (this.end + 7) >> 3));
		this.buffer = grown;
	}

	/** Write the low `bits` (0..32) bits of `value`. */
	u(bits: number, value: number): void {
		this.reserve(bits);
		const buffer = this.buffer;
		let end = this.end;
		while (bits > 0) {
			const used = end & 7;
			const free = 8 - used;
			const take = bits < free ? bits : free;
			const part = ((value >>> (bits - take)) & ((1 << take) - 1)) << (free - take);
			// Memory after `end` may hold an older, longer stream, so a new byte replaces it.
			if (used === 0) buffer[end >> 3] = part;
			else buffer[end >> 3] = buffer[end >> 3]! | part;
			end += take;
			bits -= take;
		}
		this.end = end;
	}

	flag(value: boolean): void {
		this.u(1, value ? 1 : 0);
	}

	ue(value: number): void {
		const code = value + 1;
		const length = code > 0xffffffff ? 33 : 32 - Math.clz32(code);
		this.u(length - 1, 0);
		this.u(1, 1);
		this.u(length - 1, code >>> 0);
	}

	se(value: number): void {
		this.ue(value > 0 ? value * 2 - 1 : value * -2);
	}

	/** Copy bits `fromBit` to `toBit` (exclusive) of `source`, at any alignment on both sides. */
	appendBits(source: Uint8Array, fromBit: number, toBit: number): void {
		let left = toBit - fromBit;
		if (left <= 0) return;
		this.reserve(left);
		const head = Math.min(left, -this.end & 7);
		if (head > 0) {
			this.u(head, bitsAt(source, fromBit, head));
			fromBit += head;
			left -= head;
		}
		const count = left >> 3;
		if (count > 0) {
			const buffer = this.buffer;
			let from = fromBit >> 3;
			let to = this.end >> 3;
			const shift = fromBit & 7;
			if (shift === 0) {
				buffer.set(source.subarray(from, from + count), to);
			} else {
				const back = 8 - shift;
				const stop = to + count;
				let current = source[from]! | 0;
				while (to < stop) {
					const next = source[++from]! | 0;
					buffer[to++] = (current << shift) | (next >> back);
					current = next;
				}
			}
			this.end += count * 8;
			fromBit += count * 8;
			left &= 7;
		}
		if (left > 0) this.u(left, bitsAt(source, fromBit, left));
	}

	/** Fill the last byte with ones (cabac_alignment_one_bit). */
	alignOne(): void {
		const bits = -this.end & 7;
		this.u(bits, 0xff);
	}

	alignZero(): void {
		this.u(-this.end & 7, 0);
	}

	/** rbsp_trailing_bits(): the stop bit, then zeros. */
	rbspTrailing(): void {
		this.u(1, 1);
		this.alignZero();
	}

	/** A view of what was written, valid until the next write or reset. */
	bytes(): Uint8Array {
		return this.buffer.subarray(0, (this.end + 7) >> 3);
	}
}

/** Up to 8 bits of `source` at a bit position. */
function bitsAt(source: Uint8Array, position: number, bits: number): number {
	const from = position >> 3;
	const pair = (source[from]! << 8) | (source[from + 1] ?? 0);
	return (pair >> (16 - (position & 7) - bits)) & ((1 << bits) - 1);
}

/**
 * Remove emulation prevention bytes. `limit` stops after that many input bytes, for reading only a
 * header. Returns a view of the input when there is nothing to remove.
 */
export function unescapeNal(nal: Uint8Array, limit = nal.length): Uint8Array {
	const length = Math.min(limit, nal.length);
	let out: Uint8Array | null = null;
	let size = 0;
	let copied = 0;
	let i = 2;
	while (i < length) {
		const byte = nal[i]!;
		if (byte > 3) {
			i += 3;
		} else if (byte === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) {
			out ??= new Uint8Array(length);
			out.set(nal.subarray(copied, i), size);
			size += i - copied;
			copied = i + 1;
			// The zero count starts again after the removed byte.
			i += 3;
		} else {
			i++;
		}
	}
	if (!out) return nal.subarray(0, length);
	out.set(nal.subarray(copied, length), size);
	return out.subarray(0, size + length - copied);
}

/** Insert emulation prevention bytes. Returns the input itself when none are needed. */
export function escapeNal(rbsp: Uint8Array): Uint8Array {
	const length = rbsp.length;
	let out: Uint8Array | null = null;
	let size = 0;
	let copied = 0;
	let i = 2;
	while (i < length) {
		const byte = rbsp[i]!;
		if (byte > 3) {
			i += 3;
		} else if (rbsp[i - 1] === 0 && rbsp[i - 2] === 0) {
			// At worst every second byte from here on needs one, plus the one after the last byte.
			out ??= new Uint8Array(length + ((length - i) >> 1) + 2);
			out.set(rbsp.subarray(copied, i), size);
			size += i - copied;
			out[size++] = 3;
			copied = i;
			i += 2;
		} else {
			i++;
		}
	}
	// A NAL may not end in a zero byte: decoders strip it as padding.
	const endsInZero = length > 1 && rbsp[length - 1] === 0;
	if (!out) {
		if (!endsInZero) return rbsp;
		out = new Uint8Array(length + 1);
	}
	out.set(rbsp.subarray(copied), size);
	size += length - copied;
	if (endsInZero) out[size++] = 3;
	return out.subarray(0, size);
}

export const nalType = (nal: Uint8Array): number => nal[0]! & 31;

/** The NAL units of one length-prefixed (AVCC) packet, as views. */
export function* packetNals(packet: Uint8Array, lengthSize = 4): Generator<Uint8Array> {
	let at = 0;
	while (at + lengthSize <= packet.length) {
		let length = 0;
		for (let i = 0; i < lengthSize; i++) length = length * 256 + packet[at + i]!;
		at += lengthSize;
		if (at + length > packet.length) throw new RangeError('A NAL unit is longer than its packet.');
		if (length > 0) yield packet.subarray(at, at + length);
		at += length;
	}
}

/** The NAL units of an Annex B stream (start codes of 3 or 4 bytes), as views. */
export function* annexBNals(stream: Uint8Array): Generator<Uint8Array> {
	const length = stream.length;
	let start = -1;
	let i = 2;
	while (i < length) {
		const byte = stream[i]!;
		if (byte > 1) {
			i += 3;
		} else if (byte === 1 && stream[i - 1] === 0 && stream[i - 2] === 0) {
			if (start >= 0) yield trimZeros(stream, start, i - 2);
			start = i + 1;
			i += 3;
		} else {
			i++;
		}
	}
	if (start >= 0) yield trimZeros(stream, start, length);
}

/** Zeros before a start code belong to the start code or are padding. */
function trimZeros(stream: Uint8Array, start: number, end: number): Uint8Array {
	while (end > start && stream[end - 1] === 0) end--;
	return stream.subarray(start, end);
}

/** Join NAL units into one packet whose lengths take `lengthSize` bytes (1 to 4). */
export function joinNals(nals: readonly Uint8Array[], lengthSize = 4): Uint8Array {
	let size = 0;
	for (const nal of nals) size += lengthSize + nal.length;
	const packet = new Uint8Array(size);
	let at = 0;
	for (const nal of nals) {
		for (let left = nal.length, byte = lengthSize - 1; byte >= 0; byte--, left >>>= 8)
			packet[at + byte] = left & 0xff;
		packet.set(nal, at + lengthSize);
		at += lengthSize + nal.length;
	}
	return packet;
}
