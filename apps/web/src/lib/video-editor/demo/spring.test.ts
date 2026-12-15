import { expect, it } from 'vitest';
import { still, step, stepPoint } from './spring.ts';
it('matches analytic responses for all damping regimes', () => {
	const t = 0.25;
	expect(step(still(1), 0, t, { m: 1, k: 5, c: 2 }).value).toBeCloseTo(
		Math.exp(-t) * (Math.cos(2 * t) + 0.5 * Math.sin(2 * t)),
		10
	);
	expect(step(still(1), 0, t).value).toBeCloseTo((1 + 15 * t) * Math.exp(-15 * t), 10);
	expect(step(still(1), 0, t, { m: 1, k: 3, c: 4 }).value).toBeCloseTo(
		(3 * Math.exp(-t) - Math.exp(-3 * t)) / 2,
		10
	);
});
it('carries velocity through a retarget and reaches exact rest', () => {
	const a = step(still(0), 2, 0.09);
	expect(step(a, -2, 1e-10).velocity).toBeCloseTo(a.velocity, 6);
	expect(stepPoint({ x: a, y: still(3) }, { x: -1, y: 5 }, 5)).toEqual({
		x: still(-1),
		y: still(5)
	});
});
