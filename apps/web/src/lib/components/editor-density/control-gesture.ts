import { clampValue } from './scrub-math';

/**
 * One undo entry per gesture.
 *
 * Every editor control reports a gesture as: `onbegin` once, any number of
 * `oninput` calls while the value previews live, then exactly one `oncommit`
 * (release, Enter, blur, reset, a slider step) or `oncancel` (Esc, pointer
 * cancel, an empty draft). Callers snapshot state in `onbegin`, write without
 * history in `oninput`, write the final value and push ONE history entry in
 * `oncommit`, and restore the snapshot in `oncancel`. A commit without a
 * preceding begin (typing a value and pressing Enter) still calls `onbegin`
 * first, so callers never need a second code path.
 *
 * Video Editor sections use `timeline/actions/property-gesture.ts`, which
 * implements these callbacks on the timeline history.
 */
export interface ControlGestureCallbacks<Value = number> {
	onbegin?: () => void;
	oninput?: (value: Value) => void;
	oncommit: (value: Value) => void;
	oncancel?: () => void;
}

export interface ControlGestureBounds {
	min?: number;
	max?: number;
}

/** Normalises the events of every input surface of one control into one gesture. */
export class ControlGesture {
	#active = false;
	#live: number | null = null;
	readonly #callbacks: () => ControlGestureCallbacks;
	readonly #bounds: () => ControlGestureBounds;
	readonly #onlive: (value: number | null) => void;

	constructor(
		callbacks: () => ControlGestureCallbacks,
		bounds: () => ControlGestureBounds = () => ({}),
		onlive: (value: number | null) => void = () => {}
	) {
		this.#callbacks = callbacks;
		this.#bounds = bounds;
		this.#onlive = onlive;
	}

	get active(): boolean {
		return this.#active;
	}

	/** The previewed value while a gesture runs, otherwise null. */
	get live(): number | null {
		return this.#live;
	}

	begin(): void {
		if (this.#active) return;
		this.#active = true;
		this.#callbacks().onbegin?.();
	}

	input(value: number): void {
		const safe = this.#clamp(value);
		if (safe === null) return;
		this.begin();
		if (safe === this.#live) return;
		this.#setLive(safe);
		this.#callbacks().oninput?.(safe);
	}

	commit(value: number): void {
		const safe = this.#clamp(value);
		if (safe === null) {
			this.cancel();
			return;
		}
		this.begin();
		this.#active = false;
		this.#setLive(null);
		this.#callbacks().oncommit(safe);
	}

	/** Commits the previewed value, or cancels when nothing was previewed. */
	release(): void {
		if (!this.#active) return;
		if (this.#live === null) this.cancel();
		else this.commit(this.#live);
	}

	cancel(): void {
		if (!this.#active) return;
		this.#active = false;
		this.#setLive(null);
		this.#callbacks().oncancel?.();
	}

	#clamp(value: number): number | null {
		if (!Number.isFinite(value)) return null;
		const { min, max } = this.#bounds();
		return clampValue(value, min, max);
	}

	#setLive(value: number | null): void {
		this.#live = value;
		this.#onlive(value);
	}
}
