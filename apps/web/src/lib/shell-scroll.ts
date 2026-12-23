const RESTORE_WITHIN_MS = 1_500;

/**
 * Scroll positions for the shell's own scroller. From `md` up the page scrolls inside the shell,
 * where SvelteKit does not keep or reset positions the way it does for the window.
 */
export class ShellScroll {
	readonly #positions = new Map<string, number>();
	#stop: (() => void) | undefined;

	remember(href: string, scroller: HTMLElement) {
		this.#stop?.();
		this.#positions.set(href, scroller.scrollTop);
	}

	reset(scroller: HTMLElement) {
		this.#stop?.();
		scroller.scrollTop = 0;
	}

	/** Returns to the stored position, waiting for the content that makes it reachable. */
	restore(href: string, scroller: HTMLElement) {
		this.#stop?.();
		const target = this.#positions.get(href) ?? 0;
		const settle = () => {
			scroller.scrollTop = target;
			if (Math.abs(scroller.scrollTop - target) <= 1) this.#stop?.();
		};
		const observer = new ResizeObserver(settle);
		const timer = setTimeout(() => this.#stop?.(), RESTORE_WITHIN_MS);
		// The person's own scrolling always wins.
		const interruptions = ['wheel', 'pointerdown', 'keydown'] as const;
		this.#stop = () => {
			clearTimeout(timer);
			observer.disconnect();
			for (const type of interruptions) window.removeEventListener(type, stop);
			this.#stop = undefined;
		};
		const stop = this.#stop;
		for (const type of interruptions) {
			window.addEventListener(type, stop, { passive: true });
		}
		for (const child of scroller.children) observer.observe(child);
		settle();
	}

	destroy() {
		this.#stop?.();
	}
}
