<script lang="ts">
	import { resolve } from '$app/paths';
	import { DitherShader } from '@openpost/ui/components/dither';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Store from '@lucide/svelte/icons/store';
	import { onMount } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { availableChannelCount, availablePlatforms, managedSignupUrl } from '../../_marketing';
	import PlatformGlyph from '../PlatformGlyph.svelte';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import { hasPostizSocialLogo } from '../postiz-social-logos';
	import { createBodies, stepPile, type Body } from './pile';
	import { HALFTONE, PRESSED } from './scenes';

	/** Every channel, dropped in a heap. Tiles are links; drag one to throw it. */
	const CELL = 2;
	/** Brand grounds for channels whose mark ships as a bare glyph. */
	const grounds: Record<string, [ground: string, ink: string]> = {
		pinterest: ['#e60023', '#fff'],
		telegram: ['#229ed9', '#fff'],
		snapchat: ['#fffc00', '#000']
	};
	// Where each tile presses on the print screen. The shader reads this object on every frame.
	type Pair = [number, number, number, number];
	const pairs = Array.from({ length: PRESSED / 2 }, (): Pair => [-9, -9, -9, -9]);
	const uniforms: Record<string, number | Pair> = {
		pitch: 15,
		reach: 90,
		...Object.fromEntries(pairs.map((pair, index) => [`tile${index}`, pair]))
	};
	let section: HTMLElement;
	let pit: HTMLElement;
	let dust: HTMLCanvasElement;
	let tiles = $state<HTMLAnchorElement[]>([]);
	let loose = $state(false);

	onMount(() => {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const context = dust.getContext('2d');
		if (!context) return;
		let bodies: Body[] = [];
		let size = 0;
		let world = { width: 0, height: 0 };
		let screen = { top: 0, height: 1 };
		let frame = 0;
		let last = 0;
		let dropped = false;
		let onScreen = false;
		type Grain = { x: number; y: number; vx: number; vy: number; life: number };
		let grains: Grain[] = [];

		const measure = () => {
			world = { width: pit.clientWidth, height: pit.clientHeight };
			size = tiles[0]?.offsetWidth ?? 80;
			screen = { top: pit.offsetTop, height: section.clientHeight };
			uniforms.reach = size * 0.82;
			dust.width = Math.ceil(world.width / CELL);
			dust.height = Math.ceil(world.height / CELL);
		};
		const place = () => {
			bodies.forEach((body, index) => {
				const node = tiles[index];
				if (!node) return;
				const pair = pairs[index >> 1];
				if (pair) {
					const slot = (index % 2) * 2;
					pair[slot] = body.x / world.width;
					pair[slot + 1] = (screen.top + body.y) / screen.height;
				}
				// Tiles fade in as they leave the headline, so they never cover it.
				node.style.opacity = String(Math.min(1, Math.max(0, (body.y + size * 0.6) / size)));
				node.style.transform = `translate(${(body.x - size / 2).toFixed(1)}px, ${(body.y - size / 2).toFixed(1)}px) rotate(${body.angle.toFixed(1)}deg)`;
			});
		};
		const kick = (x: number, y: number, speed: number) => {
			const count = Math.min(22, Math.round(speed * 1.6));
			for (let i = 0; i < count; i++) {
				const side = i % 2 ? 1 : -1;
				grains.push({
					x: x + side * size * 0.4,
					y: y - 2,
					vx: side * (40 + Math.random() * 40 * speed * 0.4),
					vy: -Math.random() * 26 * speed,
					life: 0.35 + Math.random() * 0.5
				});
			}
		};
		const tick = (now: number) => {
			const delta = Math.min(0.04, (now - last) / 1000);
			last = now;
			const moving = stepPile(bodies, world, delta, kick);
			place();
			context.clearRect(0, 0, dust.width, dust.height);
			context.fillStyle = '#fffaf0';
			grains = grains.filter((grain) => (grain.life -= delta) > 0);
			for (const grain of grains) {
				grain.vy += 900 * delta;
				grain.x += grain.vx * delta;
				grain.y = Math.min(world.height - 2, grain.y + grain.vy * delta);
				context.fillRect(Math.round(grain.x / CELL), Math.round(grain.y / CELL), 1, 1);
			}
			frame =
				moving || grains.length || bodies.some((body) => body.held)
					? requestAnimationFrame(tick)
					: 0;
		};
		const wake = () => {
			if (frame || !onScreen || !dropped) return;
			last = performance.now();
			frame = requestAnimationFrame(tick);
		};

		let grabbed: { body: Body; dx: number; dy: number; travelled: number; id: number } | undefined;
		let suppressClick = false;
		const local = (event: PointerEvent) => {
			const box = pit.getBoundingClientRect();
			return { x: event.clientX - box.left, y: event.clientY - box.top };
		};
		const grab = (event: PointerEvent) => {
			if (event.button !== 0 || !(event.target instanceof Element)) return;
			const node = event.target.closest('a');
			const index = tiles.findIndex((tile) => tile === node);
			if (index < 0 || !node) return;
			const at = local(event);
			const body = bodies[index];
			suppressClick = false;
			grabbed = { body, dx: body.x - at.x, dy: body.y - at.y, travelled: 0, id: event.pointerId };
			node.setPointerCapture(event.pointerId);
		};
		const drag = (event: PointerEvent) => {
			if (!grabbed || event.pointerId !== grabbed.id) return;
			const { body } = grabbed;
			const at = local(event);
			const x = Math.min(Math.max(at.x + grabbed.dx, body.radius), world.width - body.radius);
			const y = Math.min(at.y + grabbed.dy, world.height - body.radius);
			grabbed.travelled += Math.hypot(x - body.x, y - body.y);
			if (grabbed.travelled < 5) return;
			body.held = true;
			suppressClick = true;
			// Remember a softened velocity, so letting go throws the tile.
			body.px = x - (x - body.x) * 0.55;
			body.py = y - (y - body.y) * 0.55;
			body.x = x;
			body.y = y;
			body.spin = (x - body.px) * 0.3;
			wake();
		};
		const drop = () => {
			if (!grabbed) return;
			grabbed.body.held = false;
			grabbed = undefined;
			wake();
		};
		const click = (event: MouseEvent) => {
			if (suppressClick) event.preventDefault();
			suppressClick = false;
		};
		const noNativeDrag = (event: Event) => event.preventDefault();
		pit.addEventListener('pointerdown', grab);
		pit.addEventListener('pointermove', drag);
		pit.addEventListener('pointerup', drop);
		pit.addEventListener('pointercancel', drop);
		pit.addEventListener('click', click, true);
		pit.addEventListener('dragstart', noNativeDrag);

		loose = true;
		const resized = new ResizeObserver(() => {
			const before = world.width;
			measure();
			if (!bodies.length || Math.abs(before - world.width) > 1) {
				bodies = createBodies(tiles.length, size, world);
			}
			place();
			wake();
		});
		resized.observe(pit);
		const seen = new IntersectionObserver(
			([entry]) => {
				onScreen = entry?.isIntersecting ?? false;
				if ((entry?.intersectionRatio ?? 0) > 0.35) dropped = true;
				if (!onScreen) {
					cancelAnimationFrame(frame);
					frame = 0;
				}
				wake();
			},
			{ threshold: [0, 0.4] }
		);
		seen.observe(pit);
		return () => {
			cancelAnimationFrame(frame);
			resized.disconnect();
			seen.disconnect();
			pit.removeEventListener('pointerdown', grab);
			pit.removeEventListener('pointermove', drag);
			pit.removeEventListener('pointerup', drop);
			pit.removeEventListener('pointercancel', drop);
			pit.removeEventListener('click', click, true);
			pit.removeEventListener('dragstart', noNativeDrag);
		};
	});
</script>

<section class="channels" aria-labelledby="channels-title" bind:this={section}>
	<div class="screen">
		<DitherShader
			class="size-full"
			field={HALFTONE}
			{uniforms}
			palette={['transparent', '#8f3200']}
			matrix="bayer2"
			cell={1}
			fps={40}
			stillTime={4}
		/>
	</div>
	<div class="marketing-shell head">
		<h2 id="channels-title">{availableChannelCount} channels.<br />One place to post.</h2>
		<div class="actions dark cream-cta">
			<Button href={managedSignupUrl} size="lg" class="marketing-cta">Start your free trial</Button>
			<a class="more" href={resolve('/platforms')}>
				See what each one supports <ArrowRight size={18} aria-hidden="true" />
			</a>
		</div>
	</div>
	<div class="pit" class:loose bind:this={pit}>
		<canvas bind:this={dust} aria-hidden="true"></canvas>
		<ul>
			{#each availablePlatforms as platform, index (platform.slug)}
				<li>
					<a
						bind:this={tiles[index]}
						href={resolve(`platforms/${platform.slug}`)}
						title={platform.name}
						draggable="false"
					>
						<span class="sr-only">{platform.name} publishing guide</span>
						{#if hasPostizSocialLogo(platform.slug)}
							<PostizSocialLogo platform={platform.slug} />
						{:else if platform.slug === 'googlebusiness'}
							<!-- No official mark ships with OpenPost, so the tile shows a storefront. -->
							<span class="plain" style:background="#1a73e8" style:color="#fff">
								<Store class="glyph" aria-hidden="true" />
							</span>
						{:else}
							{@const [ground, ink] = grounds[platform.slug] ?? []}
							<span class="plain" style:background={ground} style:color={ink}>
								<PlatformGlyph platform={platform.slug} class="glyph" />
							</span>
						{/if}
					</a>
				</li>
			{/each}
		</ul>
	</div>
</section>

<style>
	.channels {
		position: relative;
		isolation: isolate;
		overflow: clip;
		margin-inline: var(--landing-inset);
		border-radius: var(--landing-radius);
		background: #c24e00;
		color: #fffaf0;
		padding-bottom: 1rem;
	}
	.screen {
		position: absolute;
		z-index: -1;
		inset: 0;
	}
	.head {
		position: relative;
		padding-top: clamp(3.5rem, 7vw, 6.5rem);
	}
	h2 {
		font-size: clamp(2.5rem, 7.4vw, 6.5rem);
		font-weight: 600;
		line-height: 0.94;
		letter-spacing: -0.045em;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
		margin-top: 1.75rem;
	}
	.more {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		font-size: 1.0625rem;
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: #fffaf080;
		text-underline-offset: 5px;
	}
	.more:hover {
		text-decoration-color: currentColor;
	}
	.more:focus-visible {
		outline: 2px solid currentColor;
		outline-offset: 4px;
		border-radius: 0.25rem;
	}
	.pit {
		--size: clamp(3.75rem, 8.6vw, 8.5rem);
		position: relative;
		height: clamp(17rem, 27vw, 27rem);
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		image-rendering: pixelated;
		pointer-events: none;
	}
	ul {
		display: flex;
		height: 100%;
		flex-wrap: wrap;
		align-content: end;
		justify-content: center;
		gap: 0.75rem;
		padding-inline: 1rem;
	}
	a[draggable] {
		display: block;
		width: var(--size);
		height: var(--size);
		border-radius: 24%;
		-webkit-user-select: none;
		user-select: none;
	}
	.loose a[draggable] {
		position: absolute;
		inset: 0 auto auto 0;
		opacity: 0;
		will-change: transform;
		cursor: grab;
		touch-action: pan-y;
	}
	.loose a[draggable]:active {
		cursor: grabbing;
	}
	/* No physics: the tiles sit in rows under the headline. */
	@media (prefers-reduced-motion: reduce), (scripting: none) {
		.pit {
			height: auto;
			padding-block: 3rem 1rem;
		}
	}
	a[draggable]:focus-visible {
		outline: 3px solid #fffaf0;
		outline-offset: 3px;
	}
	a[draggable] :global(img),
	.plain {
		width: 100%;
		height: 100%;
		border-radius: 24%;
		pointer-events: none;
	}
	.plain {
		display: grid;
		place-items: center;
		background: #fffaf0;
		color: #17120f;
	}
	.plain :global(.glyph) {
		width: 56%;
		height: 56%;
	}
</style>
