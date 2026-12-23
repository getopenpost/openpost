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
	/** In order of their addresses, never two side by side. */
	private readonly free: Block[] = [];
	private readonly taken = new Map<number, number>();

	/** The contents are undefined. */
	take(bytes: number): number {
		const size = Math.ceil((bytes + SLACK) / ALIGNMENT) * ALIGNMENT;
		let best = -1;
		for (const [index, block] of this.free.entries())
			if (block.size >= size && (best < 0 || block.size < this.free[best]!.size)) best = index;
		const block = this.free[best];
		let address = this.top;
		if (block) {
			({ address } = block);
			if (block.size === size) this.free.splice(best, 1);
			else {
				block.address += size;
				block.size -= size;
			}
		} else {
			this.top += size;
			const missing = this.top - this.bytes.length;
			if (missing > 0) {
				this.memory.grow(Math.ceil(missing / PAGE));
				this.bytes = new Uint8Array(this.memory.buffer);
			}
		}
		this.taken.set(address, size);
		return address;
	}

	/**
	 * Joins what is free side by side. Sizes that change with every frame of a zoom would otherwise
	 * each leave a block behind that none of the later ones fits in.
	 */
	give(address: number): void {
		let size = this.taken.get(address);
		if (size === undefined) return;
		this.taken.delete(address);
		let at = this.free.findIndex((block) => block.address > address);
		if (at < 0) at = this.free.length;
		const after = this.free[at];
		if (after?.address === address + size) {
			size += after.size;
			this.free.splice(at, 1);
		}
		const before = this.free[at - 1];
		if (before && before.address + before.size === address) {
			address = before.address;
			size += before.size;
			this.free.splice(--at, 1);
		}
		if (address + size === this.top) this.top = address;
		else this.free.splice(at, 0, { address, size });
	}
}
