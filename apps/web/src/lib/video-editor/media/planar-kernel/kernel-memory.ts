/** Memory for planes. Nothing in it is garbage collected: give back what you take. */

const PAGE = 1 << 16;
const ALIGNMENT = 64;
/** The kernel may read this far past the end of a block. */
const SLACK = 32;

interface Block {
	address: number;
	size: number;
}

export class KernelMemory {
	readonly memory = new WebAssembly.Memory({ initial: 1 });
	/** All of it. Growing makes a new one, so never keep it. */
	bytes = new Uint8Array(this.memory.buffer);
	/** Address 0 means no block. */
	private top = ALIGNMENT;
	private readonly free: Block[] = [];
	private readonly taken = new Map<number, number>();

	/** The contents are undefined. */
	take(bytes: number): number {
		const size = Math.ceil((bytes + SLACK) / ALIGNMENT) * ALIGNMENT;
		let best = -1;
		for (const [index, block] of this.free.entries())
			if (block.size >= size && (best < 0 || block.size < this.free[best]!.size)) best = index;
		let block = this.free[best];
		if (block && block.size <= size * 2) this.free.splice(best, 1);
		else {
			block = { address: this.top, size };
			this.top += size;
			const missing = this.top - this.bytes.length;
			if (missing > 0) {
				this.memory.grow(Math.ceil(missing / PAGE));
				this.bytes = new Uint8Array(this.memory.buffer);
			}
		}
		this.taken.set(block.address, block.size);
		return block.address;
	}

	give(address: number): void {
		const size = this.taken.get(address);
		if (size === undefined) return;
		this.taken.delete(address);
		this.free.push({ address, size });
	}
}
