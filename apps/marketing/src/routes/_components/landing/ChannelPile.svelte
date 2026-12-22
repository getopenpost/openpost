<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Store from '@lucide/svelte/icons/store';
	import { onMount } from 'svelte';
	import { availableChannelCount, availablePlatforms } from '../../_marketing';
	import PlatformGlyph from '../PlatformGlyph.svelte';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import { hasPostizSocialLogo } from '../postiz-social-logos';
	import { createBodies, stepPile, type Body } from './pile';

	// Every channel, dropped in a heap. Tiles are links; drag one to throw it.

	/** Brand grounds for channels whose mark ships as a bare glyph. */
	const grounds = new Map<string, readonly [ground: string, ink: string]>([
		['pinterest', ['#e60023', '#fff']],
		['telegram', ['#229ed9', '#fff']],
		['snapchat', ['#fffc00', '#000']]
	]);
	let pit: HTMLElement;
	let tiles = $state<HTMLAnchorElement[]>([]);
	let loose = $state(false);

	onMount(() => {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		let bodies: Body[] = [];
		let size = 0;
		let world = { width: 0, height: 0 };
		let frame = 0;
		let last = 0;
		let dropped = false;
		let onScreen = false;

		const measure = () => {
			world = { width: pit.clientWidth, height: pit.clientHeight };
			size = tiles[0]?.offsetWidth ?? 80;
		};
		const place = () => {
			bodies.forEach((body, index) => {
				const node = tiles[index];
				if (!node) return;
				// Tiles fade in as they leave the headline, so they never cover it.
				node.style.opacity = String(
					Math.min(1, Math.max(0, (body.y - size * 0.25) / (size * 0.6)))
				);
				node.style.transform = `translate(${(body.x - size / 2).toFixed(1)}px, ${(body.y - size / 2).toFixed(1)}px) rotate(${body.angle.toFixed(1)}deg)`;
			});
		};
		const tick = (now: number) => {
			const delta = Math.min(0.04, (now - last) / 1000);
			last = now;
			const moving = stepPile(bodies, world, delta);
			place();
			frame = moving || bodies.some((body) => body.held) ? requestAnimationFrame(tick) : 0;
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

<section class="channels" aria-labelledby="channels-title">
	<div class="marketing-shell head">
		<h2 id="channels-title" class="landing-title">
			Post to {availableChannelCount} networks without keeping {availableChannelCount} tabs open
		</h2>
		<a class="focus-ring marketing-link" href={resolve('/platforms')}>
			See what works on each one <ArrowRight size={16} aria-hidden="true" />
		</a>
	</div>
	<div class="pit" class:loose bind:this={pit}>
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
							{@const [ground, ink] = grounds.get(platform.slug) ?? []}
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
		overflow-x: clip;
	}
	.head {
		display: grid;
		justify-items: center;
		gap: 0.75rem;
		text-align: center;
	}
	.pit {
		--size: clamp(3.5rem, 7vw, 6.75rem);
		position: relative;
		height: clamp(15rem, 21vw, 20rem);
		border-bottom: 1px solid var(--border);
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
		box-shadow:
			0 0 0 1px rgb(40 24 12 / 8%),
			0 0.75rem 1.25rem -0.75rem rgb(40 24 12 / 45%);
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
		outline: 2px solid var(--ring);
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
