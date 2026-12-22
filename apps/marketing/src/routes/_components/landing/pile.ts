/**
 * A small tile pile: circles under gravity with friction, solved by position, drawn as rounded
 * squares that keep whatever angle they roll to. Enough physics to drop, stack, and throw.
 */
export interface Body {
	x: number;
	y: number;
	/** Position one step ago. Velocity is the difference. */
	px: number;
	py: number;
	angle: number;
	spin: number;
	radius: number;
	/** Seconds before this tile joins the pile. */
	wait: number;
	held: boolean;
}

export interface Pit {
	width: number;
	height: number;
}

const GRAVITY = 2600;
const STEP = 1 / 120;
const DRAG = 0.9985;
const BOUNCE = 0.36;
const MAX_SPEED = 26;

export function createBodies(count: number, size: number, pit: Pit): Body[] {
	return Array.from({ length: count }, (_, index) => {
		// A low-discrepancy spread, so neighbours in the list land far apart.
		const x = size + ((index * 0.618) % 1) * (pit.width - size * 2);
		const y = -size * 0.6;
		const drift = ((index * 7) % 5) - 2;
		return {
			x,
			y,
			px: x - drift * 0.5,
			py: y,
			angle: ((index * 47) % 50) - 25,
			spin: drift * 0.8,
			radius: size * 0.53,
			wait: index * 0.085,
			held: false
		};
	});
}

/** Advances the pile by one frame. Returns whether anything still moves. */
export function stepPile(
	bodies: Body[],
	pit: Pit,
	delta: number,
	onImpact: (x: number, y: number, speed: number) => void
) {
	let moving = false;
	const steps = Math.min(5, Math.max(1, Math.round(delta / STEP)));
	for (let step = 0; step < steps; step++) {
		for (const body of bodies) {
			if (body.wait > 0) {
				body.wait -= STEP;
				moving = true;
				continue;
			}
			if (body.held) continue;
			let vx = (body.x - body.px) * DRAG;
			let vy = (body.y - body.py) * DRAG;
			const speed = Math.hypot(vx, vy);
			if (speed > MAX_SPEED) {
				vx *= MAX_SPEED / speed;
				vy *= MAX_SPEED / speed;
			}
			body.px = body.x;
			body.py = body.y;
			body.x += vx;
			body.y += vy + GRAVITY * STEP * STEP;
			body.angle += body.spin;
			body.spin *= 0.985;
			if (speed > 0.09 || Math.abs(body.spin) > 0.03) moving = true;
		}
		for (let pass = 0; pass < 3; pass++) {
			for (let i = 0; i < bodies.length; i++) {
				const a = bodies[i];
				if (a.wait > 0) continue;
				for (let j = i + 1; j < bodies.length; j++) {
					const b = bodies[j];
					if (b.wait > 0) continue;
					const dx = b.x - a.x;
					const dy = b.y - a.y;
					const reach = a.radius + b.radius;
					const distance = Math.hypot(dx, dy) || 0.01;
					if (distance >= reach) continue;
					const push = (reach - distance) / distance / 2;
					const share = a.held || b.held ? 2 : 1;
					if (!a.held) {
						a.x -= dx * push * share;
						a.y -= dy * push * share;
					}
					if (!b.held) {
						b.x += dx * push * share;
						b.y += dy * push * share;
					}
					// Surfaces that slide past each other turn both tiles.
					const slip =
						((b.x - b.px - (a.x - a.px)) * -dy + (b.y - b.py - (a.y - a.py)) * dx) / distance;
					a.spin += slip * 0.05;
					b.spin += slip * 0.05;
				}
			}
			for (const body of bodies) {
				if (body.wait > 0) continue;
				const floor = pit.height - body.radius;
				if (body.y > floor) {
					const vy = body.y - body.py;
					if (vy > 5 && pass === 0) onImpact(body.x, pit.height, vy);
					body.y = floor;
					body.py = floor + (vy > 1.2 ? vy * BOUNCE : 0);
					// Friction, and rolling along the ground.
					const vx = body.x - body.px;
					body.px = body.x - vx * 0.985;
					body.spin += (((vx / body.radius) * 180) / Math.PI - body.spin) * 0.12;
				}
				if (body.x < body.radius || body.x > pit.width - body.radius) {
					const vx = body.x - body.px;
					body.x = Math.min(Math.max(body.x, body.radius), pit.width - body.radius);
					body.px = body.x + vx * BOUNCE;
				}
			}
		}
	}
	return moving;
}
