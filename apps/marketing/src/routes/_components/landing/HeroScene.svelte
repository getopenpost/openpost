<script lang="ts">
	import { createFrameLoop, mountDitherShader } from '@openpost/dither/engine';
	import { onMount } from 'svelte';
	import { FAR_SIDE, flightFrame, FLIGHT_GLSL } from './paper-plane';

	/**
	 * The home page scene: sunrise over the edge of a planet at night, with the brand's paper plane
	 * in orbit. One fragment shader draws all of it at one pixel per dither cell. `horizon` is the
	 * planet's edge under the sun, in CSS pixels from the top.
	 */
	let { horizon, roll = 0 }: { horizon: number; roll?: number } = $props();

	const CELL = 2;
	// The scene is night in both schemes, so its inks are fixed.
	const PALETTE = [
		'transparent',
		'#ff6a1a',
		'#ffb648',
		'#2f8f6b',
		'#8f7bf0',
		'#fff4e0',
		'#cbb894',
		'#07090f',
		'#3a63d8',
		'#a8330a'
	] as const;

	// Every cell is decided in `colorField`. `field` only has to say "always draw".
	const FIELD = `float field(vec2 uv, vec2 res, float t) { return 1.0; }`;
	const SCENE = `
${FLIGHT_GLSL}

float b2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float b4(vec2 a) { return b2(0.5 * a) * 0.25 + b2(a); }
float b8(vec2 a) { return b4(0.5 * a) * 0.25 + b2(a) + 0.0078; }

vec4 inkAt(float index) { return dither_paletteEntry(index); }

float cross2(vec2 a, vec2 b) { return a.x * b.y - a.y * b.x; }
float segment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  return length(p - a - ab * clamp(dot(p - a, ab) / max(dot(ab, ab), 0.001), 0.0, 1.0));
}

/** Paints one face of the plane over \`under\`. \`b.zw\` carries its shade and its ink. */
vec4 face(vec4 under, vec2 p, vec4 a, vec4 b, float th) {
  vec2 v0 = a.xy, v1 = a.zw, v2 = b.xy;
  float s0 = cross2(v1 - v0, p - v0), s1 = cross2(v2 - v1, p - v1), s2 = cross2(v0 - v2, p - v2);
  bool inside = (s0 >= 0.0 && s1 >= 0.0 && s2 >= 0.0) || (s0 <= 0.0 && s1 <= 0.0 && s2 <= 0.0);
  float edge = min(segment(p, v0, v1), min(segment(p, v1, v2), segment(p, v2, v0)));
  if (edge < cell * 0.6) return inkAt(7.0);
  if (!inside) return under;
  float index = floor(b.w + 0.5);
  if (index == 5.0) return b.z > th ? inkAt(6.0) : inkAt(5.0);
  return b.z > th ? inkAt(7.0) : inkAt(index);
}

/** Heat, from nothing through rust, orange and amber to cream. */
vec4 warm(float v, float th, vec4 under) {
  float s = clamp(v, 0.0, 0.999) * 4.0;
  float i = floor(s) + step(th, fract(s));
  if (i < 0.5) return under;
  if (i < 1.5) return inkAt(9.0);
  if (i < 2.5) return inkAt(1.0);
  if (i < 3.5) return inkAt(2.0);
  return inkAt(5.0);
}
/** Air away from the sun, from nothing through blue to lilac and cream. */
vec4 cool(float v, float th, vec4 under) {
  float s = clamp(v, 0.0, 0.999) * 3.0;
  float i = floor(s) + step(th, fract(s));
  if (i < 0.5) return under;
  if (i < 1.5) return inkAt(8.0);
  if (i < 2.5) return inkAt(4.0);
  return inkAt(5.0);
}

/** 1 behind the headline block, 0 away from it. */
float quiet(vec2 p) {
  vec2 q = (p - copyBox.xy) / copyBox.zw;
  return 1.0 - smoothstep(0.85, 1.4, length(q * q));
}

vec4 colorField(vec2 uv, vec2 res, float t) {
  vec2 at = floor(uv * res);
  // Two grains: film-like blue noise for light in the air, an ordered matrix for the ground.
  float grain = (floor(texture2D(u_thresholds, (mod(at, u_matrixSize) + 0.5) / u_matrixSize).r * 255.0 + 0.5) + 0.5 * u_rankStep) / 256.0;
  float th = b8(at);
  vec2 p = vec2(uv.x * size.x, (1.0 - uv.y) * size.y);
  vec2 heart = vec2(sunX, horizonY + planetR);
  float height = length(p - heart) - planetR;
  vec2 sun = vec2(sunX, horizonY + sunR * (0.3 - rise));
  float d = length(p - sun);
  vec4 ink = vec4(0.0);
  // The copy clears the air around it, but never bites into the sun.
  float calm = quiet(p) * smoothstep(sunR * 1.05, sunR * 1.7, d);

  if (height > 0.0) {
    // Stars, a few of them twinkling.
    vec2 block = floor(at / 11.0);
    vec2 spot = 1.0 + floor(vec2(hash21(block + 13.1), hash21(block.yx + 7.3)) * 9.0);
    vec2 away = abs(at - block * 11.0 - spot);
    float seed = hash21(block * 1.37 + 0.71);
    float blink = step(0.3, fract(seed * 91.0 + t * 0.11 * (0.4 + seed)));
    float bright = step(0.988, seed);
    if (seed > 0.86 && calm < 0.02 && away.x + away.y <= bright && blink > hash21(block + 3.3)) ink = inkAt(seed > 0.95 ? 5.0 : 4.0);

    // Curtains of light in the north, far from the sun.
    float sway = snoise(vec2(p.x * 0.0026, t * 0.05)) * 34.0 + snoise(vec2(p.x * 0.008 + 4.0, t * 0.08)) * 10.0;
    float above = horizonY - 74.0 - p.y + sway;
    float rays = 0.35 + 0.65 * smoothstep(0.3, 0.75, fbm(vec2(p.x * 0.02 + sway * 0.03, t * 0.06)));
    float side = smoothstep(sunR * 1.15, sunR * 2.5, abs(p.x - sunX));
    float veil = (above > 0.0 ? exp(-above / 84.0) : exp(above / 9.0)) * rays * side * (1.0 - calm);
    if (veil * 0.62 > grain) ink = inkAt(veil > 0.55 + grain * 0.4 ? 5.0 : 3.0);

    // Corona: long uneven rays that turn slowly around the sun.
    float a = atan(p.y - sun.y, p.x - sun.x);
    float spokes = 0.5 + 0.5 * snoise(vec2(a * 5.0 + t * 0.05, d * 0.0016 - t * 0.06));
    float fine = 0.5 + 0.5 * snoise(vec2(a * 16.0 - t * 0.04, t * 0.07));
    float out_ = max(d - sunR, 0.0) / sunR;
    float glow = exp(-out_ * 3.4) * 0.98 + exp(-out_ * mix(2.4, 0.9, spokes)) * (0.18 + 0.34 * spokes * fine);
    glow += pointer.z * 0.2 * exp(-dot(p - pointer.xy, p - pointer.xy) / 9000.0);
    glow *= 1.0 - calm;
    float shock = burst.z > 0.0 ? 1.0 - smoothstep(0.0, 34.0, abs(length(p - burst.xy) - burst.z)) : 0.0;
    ink = warm(max(glow * 0.92, shock * burst.w), grain, ink);
    if (d < sunR) {
      // The disc boils: brightest at its heart, granulated toward the edge.
      float boil = fbm(p * 0.02 + vec2(t * 0.06, -t * 0.09)) - 0.5;
      ink = warm(1.0 - 0.34 * pow(d / sunR, 3.0) + boil * 0.42 * (d / sunR), grain, ink);
    }

    // The air itself: a thin bright line hugging the ground, hot near the sun and blue away from it.
    float hot = exp(-pow(abs(p.x - sunX) / (sunR * 1.5), 2.0));
    float band = exp(-height / 7.0) + 0.42 * exp(-height / 30.0);
    if (hot > grain) ink = warm(band * (0.7 + 0.5 * hot), th, ink);
    else ink = cool(band * 0.92, th, ink);
  } else {
    // The ground at night. Squeezing depth toward the edge bends it like a globe.
    float depth = -height;
    vec2 map = vec2((p.x - sunX) / (180.0 + depth * 0.9), pow(depth, 0.62) * 0.052 - t * 0.012);
    float land = fbm(map * 1.7 + vec2(8.0, 3.0));
    float coast = 1.0 - smoothstep(0.0, 0.016, abs(land - 0.52));
    float hot = exp(-pow(abs(p.x - sunX) / (sunR * 1.25), 2.0));
    ink = inkAt(7.0);
    if (land > 0.52 && 0.2 + 0.35 * (land - 0.52) * 4.0 > th) ink = inkAt(8.0);
    if (coast * 0.7 > th) ink = inkAt(4.0);
    // Dawn spills over the edge.
    ink = warm(hot * exp(-depth / (26.0 + 40.0 * hot)) * 0.95, th, ink);
    // Cities: every light is someone posting.
    float town = smoothstep(0.55, 0.8, fbm(map * 5.0 + 21.0)) * step(0.52, land);
    float lamp = hash21(floor(at / 2.0) + 0.5);
    if (lamp > 1.0 - 0.34 * town && fract(lamp * 77.0 + t * 0.25) > 0.22) ink = inkAt(lamp > 0.97 ? 5.0 : 2.0);
  }

  // Contrail: a dotted line of posts already sent.
  for (int i = 1; i < 30; i++) {
    float back = float(i);
    vec3 dot3 = flightPoint(flight - back * 0.05, orbit, view);
    if (dot3.z < farSide && (d < sunR || height < 0.0)) continue;
    vec2 away = abs(p - dot3.xy);
    float half_ = max(cell * 0.6, dot3.z * 2.4 * (1.0 - back / 34.0));
    if (max(away.x, away.y) < half_ && 1.05 - back / 30.0 > th) ink = inkAt(5.0);
  }

  if (flightPoint(flight, orbit, view).z < farSide && (d < sunR || height < 0.0)) return ink;
  ink = face(ink, p, f0a, f0b, th);
  ink = face(ink, p, f1a, f1b, th);
  ink = face(ink, p, f2a, f2b, th);
  return face(ink, p, f3a, f3b, th);
}
`;

	let root: HTMLDivElement;
	let ready = $state(false);
	let spin = 0;
	let seenRoll = 0;
	$effect(() => {
		if (roll > seenRoll) spin = Math.max(spin, 1);
		seenRoll = roll;
	});

	onMount(() => {
		type V2 = [number, number];
		type V4 = [number, number, number, number];
		// The shader reads this object on every frame, so the plane moves without re-rendering.
		const u: Record<string, number | V2 | [number, number, number] | V4> = {
			size: [1, 1],
			cell: CELL,
			horizonY: horizon,
			sunR: 300,
			sunX: 0,
			planetR: 1000,
			rise: 0.4,
			copyBox: [0, 0, 1, 1],
			farSide: FAR_SIDE,
			lift: 0,
			pointer: [0, 0, 0],
			burst: [0, 0, 0, 0],
			flight: 0,
			orbit: [0, 0, 1, 1],
			view: [1, 1, 0, 0],
			f0a: [0, 0, 0, 0],
			f0b: [0, 0, 0, 5],
			f1a: [0, 0, 0, 0],
			f1b: [0, 0, 0, 5],
			f2a: [0, 0, 0, 0],
			f2b: [0, 0, 0, 5],
			f3a: [0, 0, 0, 0],
			f3b: [0, 0, 0, 5]
		};
		let width = 1;
		let beside = true;
		let sunX = 0;
		const measure = () => {
			width = root.clientWidth || 1;
			const height = root.clientHeight || 1;
			u.size = [width, height];
			u.horizonY = horizon;
			// Beside the copy when there is room, under it on a phone.
			beside = width >= 960;
			sunX = beside ? width * 0.5 + Math.min(width * 0.23, 390) : width * 0.5;
			u.sunX = sunX;
			u.sunR = beside ? Math.min(width * 0.14, 230) : Math.min(width * 0.24, 130);
			u.planetR = Math.max(width * 1.05, 900);
			u.rise = 0.5;
			u.copyBox = beside
				? [width * 0.5 - Math.min(width * 0.24, 330), horizon * 0.54, 430, horizon * 0.54]
				: [width * 0.5, horizon * 0.42, width * 0.62, horizon * 0.44];
		};
		measure();

		const pointer = { x: 0, y: 0, energy: 0, target: 0 };
		const burst = { x: 0, y: 0, age: Number.POSITIVE_INFINITY };
		const move = (event: PointerEvent) => {
			if (event.pointerType === 'touch') return;
			const box = root.getBoundingClientRect();
			pointer.x = event.clientX - box.left;
			pointer.y = event.clientY - box.top;
			pointer.target = pointer.y < box.height && pointer.y > 0 ? 1 : 0;
		};
		const press = (event: PointerEvent) => {
			const box = root.getBoundingClientRect();
			const y = event.clientY - box.top;
			if (y < 0 || y > box.height) return;
			burst.x = event.clientX - box.left;
			burst.y = y;
			burst.age = 0;
			spin = Math.max(spin, 1);
		};
		const leave = () => (pointer.target = 0);
		window.addEventListener('pointermove', move, { passive: true });
		window.addEventListener('pointerdown', press, { passive: true });
		document.documentElement.addEventListener('pointerleave', leave);

		// Starts at the sun's right edge, so the first pass crosses in front of it.
		let angle = -0.35;
		let entered = 0;
		const place = (delta: number) => {
			entered = Math.min(1, entered + delta / 2.4);
			const settle = 1 - Math.pow(1 - entered, 3);
			// Arrives fast, then cruises, and hurries through the stretch hidden behind the sun.
			const hidden = Math.max(0, -Math.sin(angle));
			angle += delta * (0.36 * (1 + hidden * 1.6) + (1 - settle) * 1.5);
			spin = Math.max(0, spin - delta / 1.1);
			pointer.energy += (pointer.target - pointer.energy) * (1 - Math.exp(-delta / 0.18));
			burst.age += delta;
			u.pointer = [pointer.x, pointer.y, pointer.energy];
			u.burst =
				burst.age < 1.4
					? [burst.x, burst.y, 12 + burst.age * 560, Math.pow(1 - burst.age / 1.4, 2) * 0.8]
					: [0, 0, 0, 0];
			u.lift = Math.min(window.scrollY * 0.14, 80) - (1 - settle) * 140;
			const frame = flightFrame({
				angle,
				center: [sunX - (beside ? 16 : 0), beside ? horizon * 0.5 : horizon - 116],
				// Wide enough to clear the sun on both sides.
				radius: beside ? Math.min(width * 0.47, 690) : Math.min(width * 0.72, 420),
				size: beside ? Math.min(Math.max(width * 0.062, 64), 92) : 44,
				roll: spin > 0 ? (1 - Math.pow(spin, 2)) * Math.PI * 2 : 0
			});
			u.flight = angle;
			u.orbit = frame.orbit;
			u.view = frame.view;
			frame.faces.forEach((points, index) => {
				u[`f${index}a`] = points[0];
				u[`f${index}b`] = points[1];
			});
		};
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (still) {
			entered = 1;
			angle = 2;
		}
		place(0);

		const observer = new ResizeObserver(() => {
			measure();
			place(0);
		});
		observer.observe(root);
		const shader = mountDitherShader(root, {
			field: FIELD,
			colorField: SCENE,
			palette: PALETTE,
			uniforms: u,
			cell: CELL,
			matrix: 'blue-noise',
			fps: 40,
			stillTime: 6,
			onState: (state) => (ready = state !== 'fallback')
		});
		const loop = createFrameLoop((_, delta) => place(delta), { target: root, fps: 60 });
		return () => {
			loop.destroy();
			shader.destroy();
			observer.disconnect();
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerdown', press);
			document.documentElement.removeEventListener('pointerleave', leave);
		};
	});
</script>

<div bind:this={root} class="scene" class:ready aria-hidden="true">
	<div class="still" style:--line="{horizon}px"></div>
</div>

<style>
	.scene {
		position: absolute;
		z-index: -1;
		inset: 0;
		overflow: hidden;
		pointer-events: none;
	}
	.scene :global(canvas) {
		position: absolute;
		top: 0;
		left: 0;
		image-rendering: pixelated;
		opacity: 0;
		transition: opacity 500ms var(--marketing-ease-out);
	}
	.scene.ready :global(canvas) {
		opacity: 1;
	}
	/* Without WebGL: the same sun and planet edge as plain gradients. */
	.still {
		position: absolute;
		inset: 0;
		background:
			radial-gradient(
				160vw 160vw at 72% calc(var(--line) + 160vw),
				#07090f calc(100% - 3px),
				#ffb648 calc(100% - 2px),
				transparent
			),
			radial-gradient(circle at 72% var(--line), #ffb648 0 9rem, #ff6a1a66 11rem, transparent 26rem);
		background-repeat: no-repeat;
	}
	.ready .still {
		display: none;
	}
	@media (forced-colors: active) {
		.scene {
			display: none;
		}
	}
</style>
