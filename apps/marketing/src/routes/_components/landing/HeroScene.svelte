<script lang="ts">
	import { createFrameLoop, mountDitherShader } from '@openpost/dither/engine';
	import { DitherWave } from '@openpost/ui/components/dither';
	import { onMount } from 'svelte';
	import { FAR_SIDE, flightFrame, FLIGHT_GLSL } from './paper-plane';

	/**
	 * The home page scene: a dithered sun over water, rings going out from it like a broadcast,
	 * and the brand's paper plane circling the headline. One fragment shader draws all of it at
	 * one pixel per dither cell. `horizon` is the waterline in CSS pixels from the top.
	 */
	let { horizon, roll = 0 }: { horizon: number; roll?: number } = $props();

	const CELL = 3;
	const PALETTE = [
		'transparent',
		'--art-orange',
		'--art-amber',
		'--art-green',
		'--art-lilac',
		'--art-cream',
		'--art-shade',
		'--art-outline'
	] as const;

	// Every cell is decided in `colorField`, which picks one ink per cell with the same Bayer
	// thresholds as the rest of the site. `field` only has to say "always draw".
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
  if (edge < cell * 0.55) return inkAt(7.0);
  if (!inside) return under;
  float index = floor(b.w + 0.5);
  if (index == 5.0) return b.z > th ? inkAt(6.0) : inkAt(5.0);
  return b.z > th ? inkAt(7.0) : inkAt(index);
}

float swellY(float x, float t, float layer) {
  if (layer < 0.5) return -26.0 + 12.0 * sin(x * 0.011 + t * 0.22) + 5.0 * sin(x * 0.027 - t * 0.17);
  if (layer < 1.5) return 8.0 + 18.0 * sin(x * 0.0085 - t * 0.26 + 1.7) + 6.0 * sin(x * 0.019 + t * 0.2);
  return 58.0 + 26.0 * sin(x * 0.0066 + t * 0.3 + 3.1) + 7.0 * sin(x * 0.016 - t * 0.21);
}

/** 1 behind the headline block, 0 away from it, so the copy sits on nearly clean canvas. */
float quiet(vec2 p) {
  vec2 q = (p - copyBox.xy) / copyBox.zw;
  return 1.0 - smoothstep(0.85, 1.35, length(q * q));
}

vec4 colorField(vec2 uv, vec2 res, float t) {
  vec2 at = floor(uv * res);
  float th = b8(at);
  vec2 p = vec2(uv.x * size.x, (1.0 - uv.y) * size.y);
  float mid = sunX;
  float line = horizonY;
  vec2 sun = vec2(mid, line - sunR * rise - lift);
  float d = length(p - sun);
  vec4 ink = vec4(0.0);

  // Sky: lilac haze that thickens toward the water.
  float up = clamp((line - p.y) / (sunR * 1.15), 0.0, 1.0);
  float haze = pow(1.0 - up, 2.4) * 0.5 * (0.72 + 0.28 * snoise(vec2(p.x * 0.0022 + t * 0.014, p.y * 0.008)));
  haze *= 1.0 - quiet(p);
  haze += pointer.z * 0.34 * exp(-dot(p - pointer.xy, p - pointer.xy) / 9000.0);
  if (haze > th) ink = inkAt(4.0);

  // Broadcast: rings leave the sun and thin out with distance.
  float travel = d - sunR;
  if (travel > 0.0) {
    float phase = fract(travel / ringGap - t * 0.11);
    float ring = smoothstep(0.0, 0.1, phase) * (1.0 - smoothstep(0.1, 0.42, phase));
    float reach = exp(-travel / (sunR * 0.8)) * (1.0 - quiet(p)) * smoothstep(48.0, 130.0, p.y);
    if (ring * reach * 0.6 + 0.6 * exp(-travel / (sunR * 0.075)) > th) ink = inkAt(1.0);
  }
  float shock = burst.z > 0.0 ? 1.0 - smoothstep(0.0, 26.0, abs(length(p - burst.xy) - burst.z)) : 0.0;
  if (shock * burst.w > th) ink = inkAt(1.0);

  // Sun: solid at the crown, dissolving into amber at the water.
  if (d < sunR) {
    float down = clamp((p.y - (sun.y - sunR)) / (sunR * 1.05), 0.0, 1.0);
    ink = pow(down, 1.25) * 0.92 > th ? inkAt(2.0) : inkAt(1.0);
  }

  // Water: three swells, each hiding what is behind it.
  float x = (uv.x - 0.5) * max(size.x, 620.0);
  float push = pointer.z * 16.0 * exp(-abs(p.x - pointer.x) / 120.0);
  for (int i = 0; i < 3; i++) {
    float layer = float(i);
    float depth = p.y - line - swellY(x, t, layer) + push * (1.0 - layer * 0.25);
    if (depth > 0.0) {
      float lip = 1.0 - smoothstep(0.0, 7.0, depth);
      float body = (0.42 + 0.2 * layer) * exp(-depth / (70.0 + 60.0 * layer));
      ink = vec4(0.0);
      // The sun's reflection breaks into short horizontal glints.
      float lane = exp(-pow((p.x - mid) / (sunR * (0.5 + depth * 0.004)), 2.0));
      float glint = snoise(vec2(p.x * 0.013, p.y * 0.11 - t * 0.5 + layer * 9.0));
      if (lane * smoothstep(-0.1, 0.75, glint) * 0.95 > th) ink = inkAt(layer > 0.5 ? 1.0 : 2.0);
      if (max(lip * 0.95, body) > th) ink = inkAt(3.0);
    }
  }

  // Everything lets go before the canvas ends.
  float fade = smoothstep(size.y, size.y - 150.0, p.y);
  if (fade < th) ink = vec4(0.0);

  // Contrail: a dotted line of posts already sent.
  for (int i = 1; i < 26; i++) {
    float back = float(i);
    vec3 dot3 = flightPoint(flight - back * 0.062, orbit, view);
    if (dot3.z < farSide && d < sunR) continue;
    vec2 away = abs(p - dot3.xy);
    float half_ = max(cell * 0.6, dot3.z * 2.6 * (1.0 - back / 30.0));
    if (max(away.x, away.y) < half_ && 1.05 - back / 26.0 > th) ink = inkAt(1.0);
  }

  if (flightPoint(flight, orbit, view).z < farSide && d < sunR) return ink;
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
			rise: 0.4,
			copyBox: [0, 0, 1, 1],
			farSide: FAR_SIDE,
			ringGap: 120,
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
			u.sunR = beside ? Math.min(width * 0.235, horizon * 0.56, 400) : Math.min(width * 0.36, 210);
			u.rise = beside ? 0.36 : -0.12;
			u.ringGap = Math.min(Math.max(width * 0.075, 58), 112);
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
	<div class="still" style:top="{horizon - 40}px"><DitherWave /></div>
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
	.still {
		position: absolute;
		inset-inline: 0;
		height: 140px;
		color: var(--art-green);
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
