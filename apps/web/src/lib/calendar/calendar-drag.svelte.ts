import { tick } from 'svelte';
import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';
import type { CalendarDay } from './calendar-days.ts';
import type { CalendarItem } from './calendar-item.ts';

const MOUSE_SLOP = 4;
const TOUCH_SLOP = 8;
const TOUCH_HOLD = 320;
const EDGE = 56;
const MAX_SCROLL_SPEED = 720;
const SETTLE = 180;

/** Where a post would go, resolved to the exact instant that will be saved. */
export interface MoveTarget {
	day: CalendarDay;
	minutes: number;
	at: string;
	/** Read aloud and drawn on the card: "Fri 26, 9:00 AM". */
	label: string;
}

export interface MovePoint {
	x: number;
	y: number;
	/** Top edge of the card, which is what lines up with an hour. */
	top: number;
}

export type MoveKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

interface CalendarDragOptions {
	resolve: (item: CalendarItem, point: MovePoint) => MoveTarget | null;
	step: (item: CalendarItem, from: MoveTarget | null, key: MoveKey) => MoveTarget | null;
	drop: (item: CalendarItem, target: MoveTarget) => void;
	/** Let go away from every time. */
	away?: (item: CalendarItem, point: MovePoint) => void;
	/** The chip that shows a post, wherever it is now. */
	chip: (key: string) => HTMLElement | null;
	scroller: () => HTMLElement | undefined;
	/** Where it starts to scroll, when that is not at the edges of the scroller. */
	edges?: () => { top: number; bottom: number };
}

interface Press {
	pointerId: number;
	touch: boolean;
	item: CalendarItem;
	source: HTMLElement;
	startX: number;
	startY: number;
	x: number;
	y: number;
	offsetX: number;
	offsetY: number;
	timer: ReturnType<typeof setTimeout> | undefined;
	stop: AbortController;
}

/**
 * Moves one post at a time. The card stays exactly under the pointer; the view draws `target` as a
 * place held open. A press during the landing takes over at once.
 */
export class CalendarDrag {
	/** The post being moved, by pointer or keyboard. */
	item = $state.raw<CalendarItem | null>(null);
	target = $state.raw<MoveTarget | null>(null);
	/** Set while the card is on screen, including its way down. */
	card = $state.raw<{ item: CalendarItem; width: number } | null>(null);
	/** The chip that waits for the card to land on it. */
	landing = $state('');
	cardElement = $state.raw<HTMLElement>();

	#options: CalendarDragOptions;
	#press: Press | null = null;
	#frame = 0;
	#lastFrame = 0;
	#scrollRest = 0;
	#animation: Animation | null = null;
	#clickGuard?: AbortController;

	constructor(options: CalendarDragOptions) {
		this.#options = options;
	}

	press(event: PointerEvent, item: CalendarItem): void {
		if (event.button !== 0 || !event.isPrimary || !item.movable) return;
		if (!(event.currentTarget instanceof HTMLElement)) return;
		this.cancel(false);
		const source = event.currentTarget;
		const bounds = source.getBoundingClientRect();
		const touch = event.pointerType === 'touch';
		const stop = new AbortController();
		const press: Press = {
			pointerId: event.pointerId,
			touch,
			item,
			source,
			startX: event.clientX,
			startY: event.clientY,
			x: event.clientX,
			y: event.clientY,
			offsetX: event.clientX - bounds.left,
			offsetY: event.clientY - bounds.top,
			timer: touch ? setTimeout(() => this.#lift(press), TOUCH_HOLD) : undefined,
			stop
		};
		this.#press = press;
		const { signal } = stop;
		window.addEventListener('pointermove', (move) => this.#move(move), { signal });
		window.addEventListener('pointerup', (up) => this.#up(up), { signal });
		const cancelPointer = (event: PointerEvent) => {
			if (event.pointerId === press.pointerId) this.cancel();
		};
		window.addEventListener('pointercancel', cancelPointer, { signal });
		source.addEventListener(
			'lostpointercapture',
			(event) => {
				if (event.target === source) cancelPointer(event);
			},
			{ signal }
		);
		window.addEventListener('blur', () => this.cancel(), { signal });
		window.addEventListener('keydown', (key) => this.#escape(key), { signal, capture: true });
		// Once the post is lifted the finger moves it instead of the page.
		source.addEventListener('touchmove', (move) => this.item && move.preventDefault(), {
			signal,
			passive: false
		});
		source.addEventListener('contextmenu', (menu) => touch && menu.preventDefault(), { signal });
	}

	/** Alt and an arrow key pick the post up and move it; Enter drops it, Escape puts it back. */
	keydown(event: KeyboardEvent, item: CalendarItem): void {
		const moving = this.item?.key === item.key;
		if (moving && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			this.cancel();
		} else if (moving && event.key === 'Enter') {
			event.preventDefault();
			const { target } = this;
			this.cancel(false);
			if (!target) return;
			this.#options.drop(item, target);
			void tick().then(() => this.#options.chip(item.key)?.focus());
		} else if (item.movable && isMoveKey(event.key) && (event.altKey || moving)) {
			event.preventDefault();
			const target = this.#options.step(item, moving ? this.target : null, event.key);
			if (!target) return;
			this.item = item;
			this.target = target;
		}
	}

	/** Leaving a post that is being moved by keyboard puts it back. */
	blur(item: CalendarItem): void {
		if (!this.#press && this.item?.key === item.key) this.cancel(false);
	}

	cancel(animate = true): void {
		const press = this.#release();
		const lifted = Boolean(this.card && this.item);
		this.item = null;
		this.target = null;
		if (animate && lifted && press) void this.#land(press.item.key);
		else this.#clear();
	}

	destroy(): void {
		this.cancel(false);
		this.#clickGuard?.abort();
	}

	#lift(press: Press): void {
		if (this.#press !== press) return;
		clearTimeout(press.timer);
		try {
			press.source.setPointerCapture(press.pointerId);
		} catch {
			// The pointer can be gone by the time a long press ends.
		}
		this.#clickGuard?.abort();
		this.#clickGuard = swallowNextClick(press.pointerId);
		this.card = { item: press.item, width: press.source.offsetWidth };
		this.item = press.item;
		this.#lastFrame = performance.now();
		void tick().then(() => {
			if (this.#press === press) this.#render(this.#lastFrame);
		});
	}

	#move(event: PointerEvent): void {
		const press = this.#press;
		if (!press || event.pointerId !== press.pointerId) return;
		press.x = event.clientX;
		press.y = event.clientY;
		if (this.item) return;
		const distance = Math.hypot(press.x - press.startX, press.y - press.startY);
		if (press.touch) {
			// A finger that moves first is scrolling.
			if (distance > TOUCH_SLOP) this.cancel(false);
		} else if (distance >= MOUSE_SLOP) this.#lift(press);
	}

	#up(event: PointerEvent): void {
		const press = this.#press;
		if (!press || event.pointerId !== press.pointerId) return;
		if (!this.item) return this.cancel(false);
		press.x = event.clientX;
		press.y = event.clientY;
		const target = this.#resolve(press);
		this.#release();
		this.item = null;
		this.target = null;
		// The post is already in its new place while the card comes down on it.
		if (target) this.#options.drop(press.item, target);
		else
			this.#options.away?.(press.item, {
				x: press.x,
				y: press.y,
				top: press.y - press.offsetY
			});
		void this.#land(press.item.key);
	}

	#escape(event: KeyboardEvent): void {
		if (event.key !== 'Escape') return;
		event.preventDefault();
		event.stopPropagation();
		this.cancel();
	}

	#resolve(press: Press): MoveTarget | null {
		return this.#options.resolve(press.item, {
			x: press.x,
			y: press.y,
			top: press.y - press.offsetY
		});
	}

	#render(now: number): void {
		const press = this.#press;
		if (!press || !this.item) return;
		const elapsed = Math.min(32, Math.max(0, now - this.#lastFrame));
		this.#lastFrame = now;
		const scroller = this.#options.scroller();
		if (scroller) {
			const bounds = this.#options.edges?.() ?? scroller.getBoundingClientRect();
			// Browsers drop parts of a pixel, so a slow scroll adds them up.
			this.#scrollRest += (edgeSpeed(press.y, bounds.top, bounds.bottom) * elapsed) / 1000;
			const pixels = Math.trunc(this.#scrollRest);
			this.#scrollRest -= pixels;
			if (pixels) scroller.scrollTop += pixels;
		}
		if (this.cardElement)
			this.cardElement.style.transform = `translate3d(${press.x - press.offsetX}px, ${press.y - press.offsetY}px, 0)`;
		const target = this.#resolve(press);
		if (target?.at !== this.target?.at) this.target = target;
		this.#frame = requestAnimationFrame((time) => this.#render(time));
	}

	async #land(key: string): Promise<void> {
		const card = this.cardElement;
		if (!card || reducedMotion()) return this.#clear();
		const from = card.style.transform;
		this.landing = key;
		await tick();
		const chip = this.#options.chip(key)?.getBoundingClientRect();
		if (this.landing !== key) return;
		if (!chip?.width) return this.#clear();
		const animation = card.animate(
			[{ transform: from }, { transform: `translate3d(${chip.left}px, ${chip.top}px, 0)` }],
			{ duration: SETTLE, easing: EASE_OUT, fill: 'forwards' }
		);
		this.#animation = animation;
		animation.onfinish = () => this.#clear();
	}

	#release(): Press | null {
		const press = this.#press;
		this.#press = null;
		cancelAnimationFrame(this.#frame);
		if (press) {
			clearTimeout(press.timer);
			press.stop.abort();
			if (press.source.hasPointerCapture(press.pointerId))
				press.source.releasePointerCapture(press.pointerId);
		}
		this.#scrollRest = 0;
		return press;
	}

	#clear(): void {
		if (this.#animation) {
			this.#animation.onfinish = null;
			this.#animation.cancel();
			this.#animation = null;
		}
		this.card = null;
		this.landing = '';
	}
}

/** Letting go of a lifted post ends in a click, also after Escape. That click opens nothing. */
function swallowNextClick(pointerId: number): AbortController {
	const stop = new AbortController();
	const { signal } = stop;
	window.addEventListener(
		'click',
		(event) => {
			if (!event.detail) return;
			event.preventDefault();
			event.stopPropagation();
			stop.abort();
		},
		{ capture: true, signal }
	);
	const release = (event: PointerEvent) => {
		if (event.pointerId === pointerId) setTimeout(() => stop.abort(), 50);
	};
	// A new press is a click of its own.
	window.addEventListener(
		'pointerdown',
		(event) => {
			if (event.isPrimary) stop.abort();
		},
		{ capture: true, signal }
	);
	window.addEventListener('blur', () => stop.abort(), { signal });
	window.addEventListener('pointerup', release, { signal });
	window.addEventListener('pointercancel', release, { signal });
	return stop;
}

function isMoveKey(key: string): key is MoveKey {
	return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
}

function edgeSpeed(y: number, top: number, bottom: number): number {
	const above = Math.min(1, Math.max(0, (top + EDGE - y) / EDGE));
	const below = Math.min(1, Math.max(0, (y - bottom + EDGE) / EDGE));
	return (below ** 1.6 - above ** 1.6) * MAX_SCROLL_SPEED;
}
