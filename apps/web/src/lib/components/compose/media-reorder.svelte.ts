import { tick } from 'svelte';
import { m } from '#lib/paraglide/messages.js';

interface Options {
	ids: () => string[];
	/** Commits one new order, once per drop. */
	onReorder: (ids: string[]) => void;
	/** A grab begins, so anything open on a tile can close. */
	onGrab?: () => void;
}

const DRAG_THRESHOLD = 6;

/**
 * Reorders the tiles of one wrapping grid by pointer or keyboard. The order stays local until the
 * drop, and Escape restores it.
 */
export class MediaReorder {
	grabbedId = $state('');
	/** Pointer drags follow the pointer. Keyboard moves only change the slot. */
	dragging = $state(false);
	offset = $state({ x: 0, y: 0 });
	announcement = $state('');
	private order = $state.raw<string[] | null>(null);
	private source: string[] = [];
	private root: HTMLElement | null = null;
	private pointer: { id: number; x: number; y: number; grabX: number; grabY: number } | null = null;
	private pendingPoint: { clientX: number; clientY: number } | null = null;
	private moveFrame: number | null = null;
	private candidateId = '';
	private suppressClick = false;

	readonly displayed = $derived.by(() => {
		const ids = this.options.ids();
		return this.order &&
			this.order.length === ids.length &&
			this.order.every((id) => ids.includes(id))
			? this.order
			: ids;
	});

	constructor(private options: Options) {
		$effect(() => {
			const ids = options.ids();
			if (this.order && ids.join() !== this.source.join()) this.reset();
		});
	}

	attach = (node: HTMLElement) => {
		this.root = node;
		return () => {
			this.reset();
			this.root = null;
		};
	};

	private tile(id: string): HTMLElement | null {
		return this.root?.querySelector<HTMLElement>(`[data-media-tile="${CSS.escape(id)}"]`) ?? null;
	}

	private cancelMoveFrame() {
		if (this.moveFrame !== null) {
			cancelAnimationFrame(this.moveFrame);
			this.moveFrame = null;
		}
		this.pendingPoint = null;
	}

	private reset() {
		this.cancelMoveFrame();
		this.order = null;
		this.grabbedId = '';
		this.dragging = false;
		this.pointer = null;
		this.candidateId = '';
		this.offset = { x: 0, y: 0 };
	}

	private grab(id: string) {
		this.source = [...this.options.ids()];
		this.order = [...this.source];
		this.grabbedId = id;
		this.options.onGrab?.();
		this.announcement = m.interaction_reorder_grabbed({
			name: m.common_media(),
			position: this.source.indexOf(id) + 1,
			total: this.source.length
		});
	}

	private moveTo(target: number) {
		if (!this.order) return;
		const from = this.order.indexOf(this.grabbedId);
		if (target < 0 || target >= this.order.length || target === from) return;
		const next = this.order.filter((id) => id !== this.grabbedId);
		next.splice(target, 0, this.grabbedId);
		this.order = next;
		this.announcement = m.interaction_reorder_moved({
			name: m.common_media(),
			position: target + 1,
			total: next.length
		});
	}

	private drop() {
		const next = this.order;
		const id = this.grabbedId;
		if (!next) return;
		const changed = next.join() !== this.source.join();
		// Commit first, so the tiles never return to the old order for a frame.
		if (changed) this.options.onReorder(next);
		this.reset();
		this.announcement = m.interaction_reorder_dropped({
			name: m.common_media(),
			position: next.indexOf(id) + 1
		});
	}

	private cancel() {
		this.reset();
		this.announcement = m.interaction_reorder_cancelled();
	}

	private focusHandle(id: string) {
		void tick().then(() =>
			this.tile(id)
				?.querySelector<HTMLElement>('[data-media-handle]')
				?.focus({ preventScroll: true })
		);
	}

	pointerDown = (event: PointerEvent, id: string, fromHandle = false) => {
		this.suppressClick = false;
		// Touch scrolls the page from a picture, so only the handle drags there.
		if (event.button !== 0 || !event.isPrimary || (event.pointerType === 'touch' && !fromHandle))
			return;
		if (this.options.ids().length < 2) return;
		const bounds = this.tile(id)?.getBoundingClientRect();
		if (!bounds) return;
		if (this.order) this.cancel();
		this.candidateId = id;
		this.pointer = {
			id: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			grabX: event.clientX - bounds.left,
			grabY: event.clientY - bounds.top
		};
	};

	private applyPointerMove() {
		const { pointer, root, pendingPoint } = this;
		this.pendingPoint = null;
		if (!this.dragging || !pointer || !root || !pendingPoint) return;
		const origin = root.getBoundingClientRect();
		const left = pendingPoint.clientX - pointer.grabX - origin.left;
		const top = pendingPoint.clientY - pointer.grabY - origin.top;
		const tiles = this.displayed.map((id) => this.tile(id));
		const own = this.tile(this.grabbedId);
		if (!own) return;
		const [x, y] = [left + own.offsetWidth / 2, top + own.offsetHeight / 2];
		// Layout offsets ignore the transforms in flight, so a sliding neighbour never swaps twice.
		const target = tiles.findIndex(
			(tile) =>
				tile &&
				x >= tile.offsetLeft &&
				x <= tile.offsetLeft + tile.offsetWidth &&
				y >= tile.offsetTop &&
				y <= tile.offsetTop + tile.offsetHeight
		);
		if (target >= 0) this.moveTo(target);
		void tick().then(() => {
			const tile = this.dragging && this.tile(this.grabbedId);
			if (tile) this.offset = { x: left - tile.offsetLeft, y: top - tile.offsetTop };
		});
	}

	pointerMove = (event: PointerEvent) => {
		const { pointer, root } = this;
		if (!pointer || !root || pointer.id !== event.pointerId) return;
		if (!this.dragging) {
			if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < DRAG_THRESHOLD) return;
			this.grab(this.candidateId);
			this.dragging = true;
			this.suppressClick = true;
			getSelection()?.removeAllRanges();
		}
		this.pendingPoint = { clientX: event.clientX, clientY: event.clientY };
		if (this.moveFrame === null) {
			this.moveFrame = requestAnimationFrame(() => {
				this.moveFrame = null;
				this.applyPointerMove();
			});
		}
	};

	pointerUp = (event: PointerEvent) => {
		if (this.pointer?.id !== event.pointerId) return;
		if (this.moveFrame !== null) {
			cancelAnimationFrame(this.moveFrame);
			this.moveFrame = null;
			this.applyPointerMove();
		}
		if (this.dragging) this.drop();
		this.pointer = null;
	};

	pointerCancel = (event: PointerEvent) => {
		if (this.pointer?.id === event.pointerId) this.cancel();
	};

	blur = () => {
		if (this.pointer || this.order) this.cancel();
	};

	/** A drag that ends on its own picture must not also open it. */
	clickCapture = (event: MouseEvent) => {
		if (!this.suppressClick) return;
		this.suppressClick = false;
		event.preventDefault();
		event.stopPropagation();
	};

	escape = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' || !this.pointer) return;
		event.preventDefault();
		event.stopPropagation();
		this.cancel();
	};

	handleKey = (event: KeyboardEvent, id: string) => {
		const held = this.grabbedId === id && !this.dragging;
		if (event.key === ' ' || event.key === 'Enter') {
			event.preventDefault();
			if (event.repeat) return;
			if (held) this.drop();
			else this.grab(id);
			return this.focusHandle(id);
		}
		if (event.key === 'Escape' && held) {
			event.preventDefault();
			event.stopPropagation();
			this.cancel();
			return this.focusHandle(id);
		}
		if (event.key === 'Tab' && held) return this.cancel();
		const tile = this.tile(id);
		if (!event.key.startsWith('Arrow') || !tile || !this.root || (!held && !event.ctrlKey)) return;
		event.preventDefault();
		event.stopPropagation();
		const rtl = getComputedStyle(this.root).direction === 'rtl';
		const columns = this.displayed.filter(
			(other) => this.tile(other)?.offsetTop === this.tile(this.displayed[0])?.offsetTop
		).length;
		const step = {
			ArrowLeft: rtl ? 1 : -1,
			ArrowRight: rtl ? -1 : 1,
			ArrowUp: -columns,
			ArrowDown: columns
		}[event.key];
		if (!step) return;
		if (!held) this.grab(id);
		this.moveTo((this.order ?? []).indexOf(id) + step);
		if (!held) this.drop();
		this.focusHandle(id);
	};

	/** Focus leaving for another control abandons a keyboard move. */
	handleBlur = (event: FocusEvent, id: string) => {
		if (event.relatedTarget && this.grabbedId === id && !this.dragging) this.cancel();
	};
}
