import type { DemoMotion, DemoPoint } from '../project/types.ts';

export interface Spring {
	m: number;
	k: number;
	c: number;
}
export interface State {
	value: number;
	velocity: number;
}
export const amountSpring = { m: 1, k: 225, c: 30 };
export const centerSpring = { m: 1, k: 196, c: 28 };
const rates = { gentle: 0.75, smooth: 1, quick: 1.4 };
export function preset(base: Spring, motion: DemoMotion): Spring {
	const rate = rates[motion];
	return { m: base.m, k: base.k * rate * rate, c: base.c * rate };
}
export function still(value: number): State {
	return { value, velocity: 0 };
}

// Exact state transition about a piecewise constant equilibrium. Time is in seconds.
export function step(
	state: State,
	target: number,
	dt: number,
	{ m, k, c }: Spring = amountSpring
): State {
	if (dt <= 0) return state;
	const x = state.value - target,
		v = state.velocity;
	const a = c / (2 * m),
		w2 = k / m,
		d = a * a - w2;
	let cos: number, sinc: number;
	if (d > 1e-8) {
		const r = Math.sqrt(d),
			p = Math.exp((-a + r) * dt),
			q = Math.exp((-a - r) * dt);
		cos = (p + q) / 2;
		sinc = (p - q) / (2 * r);
	} else {
		const decay = Math.exp(-a * dt),
			r = Math.sqrt(Math.max(0, -d));
		cos = decay * Math.cos(r * dt);
		sinc = decay * (r ? Math.sin(r * dt) / r : dt);
	}
	const delta = x * cos + (v + a * x) * sinc,
		velocity = v * cos - (w2 * x + a * v) * sinc;
	return Math.abs(delta) < 1e-6 && Math.abs(velocity) < 1e-5
		? still(target)
		: { value: target + delta, velocity };
}
export function stepPoint(
	state: { x: State; y: State },
	target: DemoPoint,
	dt: number,
	spring = centerSpring
) {
	return { x: step(state.x, target.x, dt, spring), y: step(state.y, target.y, dt, spring) };
}
