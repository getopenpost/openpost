<script lang="ts">
	import MousePointer2 from '@lucide/svelte/icons/mouse-pointer-2';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';
	import type { PostizSocialLogo as Platform } from '../../postiz-social-logos';

	/** A week of posts. A cursor reschedules one now and then, and a mouse can drag any of them. */
	interface Post {
		id: number;
		platform: Platform;
		day: number;
		row: number;
	}
	const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
	const times = ['9:00', '12:30', '17:00', '20:15'];
	const start: Post[] = [
		{ id: 0, platform: 'linkedin', day: 0, row: 0 },
		{ id: 1, platform: 'x', day: 0, row: 2 },
		{ id: 2, platform: 'instagram', day: 1, row: 1 },
		{ id: 3, platform: 'bluesky', day: 2, row: 0 },
		{ id: 4, platform: 'threads', day: 2, row: 3 },
		{ id: 5, platform: 'youtube', day: 3, row: 2 },
		{ id: 6, platform: 'tiktok', day: 4, row: 1 }
	];
	/** Which post the cursor moves, and where to. The last move of each post leads back to the first. */
	const moves = [
		{ id: 1, day: 1, row: 3 },
		{ id: 5, day: 4, row: 3 },
		{ id: 3, day: 3, row: 1 },
		{ id: 1, day: 0, row: 2 },
		{ id: 5, day: 3, row: 2 },
		{ id: 3, day: 2, row: 0 }
	];
	let posts = $state(start.map((post) => ({ ...post })));
	let cursor = $state({ day: 2, row: 2, shown: false });
	/** The post in hand, and how far the pointer has pulled it from its slot. */
	let held = $state<{ id: number; x: number; y: number; mouse: boolean }>();
	let board: HTMLElement;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let turn = 0;
	let onScreen = false;

	const free = (day: number, row: number, id: number) =>
		!posts.some((post) => post.id !== id && post.day === day && post.row === row);

	function wait(next: () => void, delay: number) {
		clearTimeout(timer);
		timer = setTimeout(next, delay);
	}
	function reach() {
		const move = moves[turn % moves.length];
		const post = posts.find((item) => item.id === move?.id);
		turn += 1;
		if (!move || !post) return;
		cursor = { day: post.day, row: post.row, shown: true };
		wait(() => {
			held = { id: post.id, x: 0, y: 0, mouse: false };
			wait(() => {
				if (free(move.day, move.row, post.id))
					Object.assign(post, { day: move.day, row: move.row });
				cursor = { day: post.day, row: post.row, shown: true };
				wait(() => {
					held = undefined;
					wait(reach, 1300);
				}, 760);
			}, 240);
		}, 640);
	}
	function play(visible: boolean) {
		onScreen = visible;
		clearTimeout(timer);
		if (visible) wait(reach, 700);
		else held = undefined;
	}

	let grip = { x: 0, y: 0 };
	function grab(event: PointerEvent, post: Post) {
		// Touch keeps scrolling the page.
		if (event.pointerType !== 'mouse' || event.button !== 0) return;
		if (!(event.currentTarget instanceof HTMLElement)) return;
		event.preventDefault();
		clearTimeout(timer);
		event.currentTarget.setPointerCapture(event.pointerId);
		grip = { x: event.clientX, y: event.clientY };
		cursor.shown = false;
		held = { id: post.id, x: 0, y: 0, mouse: true };
	}
	function pull(event: PointerEvent) {
		if (!held?.mouse) return;
		held.x = event.clientX - grip.x;
		held.y = event.clientY - grip.y;
	}
	function release(event: PointerEvent, post: Post) {
		if (!held?.mouse) return;
		const box = board.getBoundingClientRect();
		const day = Math.floor(((event.clientX - box.left) / box.width) * days.length);
		const row = Math.floor(((event.clientY - box.top) / box.height) * times.length);
		const inside = day >= 0 && day < days.length && row >= 0 && row < times.length;
		if (inside && free(day, row, post.id)) Object.assign(post, { day, row });
		held = undefined;
		if (onScreen) wait(reach, 4000);
	}
	$effect(() => () => clearTimeout(timer));
</script>

<div class="week" aria-hidden="true" use:live={play}>
	<div class="days">
		{#each days as day, index (day)}<span class:today={index === 1}>{day}</span>{/each}
	</div>
	<div class="board" bind:this={board}>
		{#each times as time (time)}
			{#each days as day (day)}<i></i>{/each}
		{/each}
		{#each posts as post (post.id)}
			{@const mine = held?.id === post.id}
			<div
				class="post"
				class:mine
				class:mouse={mine && held?.mouse}
				style:--day={post.day}
				style:--row={post.row}
				style:--x="{mine ? (held?.x ?? 0) : 0}px"
				style:--y="{mine ? (held?.y ?? 0) : 0}px"
				role="presentation"
				onpointerdown={(event) => grab(event, post)}
				onpointermove={pull}
				onpointerup={(event) => release(event, post)}
				onpointercancel={() => (held = undefined)}
			>
				<div><PostizSocialLogo platform={post.platform} /><span>{times[post.row]}</span></div>
			</div>
		{/each}
		<div class="hand" class:shown={cursor.shown} style:--day={cursor.day} style:--row={cursor.row}>
			<MousePointer2 size={22} fill="var(--foreground)" stroke="var(--card)" strokeWidth={1.5} />
		</div>
	</div>
</div>

<style>
	.week {
		--row-height: 3.625rem;
		padding: 0.75rem;
	}
	.days {
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		padding-bottom: 0.625rem;
		font-size: 0.8125rem;
		font-weight: 500;
		text-align: center;
		color: var(--muted-foreground);
	}
	.today {
		color: var(--primary);
	}
	.board {
		position: relative;
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		grid-auto-rows: var(--row-height);
	}
	i {
		margin: 0.1875rem;
		border-radius: 0.625rem;
		background: color-mix(in oklab, var(--foreground) 4%, transparent);
	}
	.post,
	.hand {
		position: absolute;
		inset: 0 auto auto 0;
		width: 20%;
		height: var(--row-height);
		transform: translate(calc(var(--day) * 100%), calc(var(--row) * 100%));
		transition: transform 620ms cubic-bezier(0.3, 0.9, 0.3, 1);
	}
	.post {
		padding: 0.1875rem;
		cursor: grab;
		-webkit-user-select: none;
		user-select: none;
	}
	.post > div {
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 0.1875rem;
		height: 100%;
		border-radius: 0.625rem;
		background: var(--card);
		font-size: 0.75rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		line-height: 1;
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--foreground) 11%, transparent),
			0 1px 3px color-mix(in oklab, var(--foreground) 8%, transparent);
		translate: var(--x) var(--y);
		transition:
			rotate 200ms ease-out,
			scale 200ms ease-out,
			translate 320ms var(--marketing-ease-out),
			box-shadow 200ms ease-out;
	}
	.post :global(img) {
		width: 1.375rem;
		height: 1.375rem;
		border-radius: 0.3125rem;
		pointer-events: none;
	}
	.mine {
		z-index: 1;
	}
	.mine > div {
		rotate: 4deg;
		scale: 1.1;
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--foreground) 11%, transparent),
			0 1rem 1.5rem -0.5rem color-mix(in oklab, var(--art-shade) 45%, transparent);
	}
	.mouse {
		cursor: grabbing;
	}
	.mouse > div {
		transition-duration: 200ms, 200ms, 0ms, 200ms;
	}
	.hand {
		z-index: 2;
		display: grid;
		place-items: end;
		padding: 0 0.375rem 0.125rem 0;
		opacity: 0;
		pointer-events: none;
		transition:
			transform 620ms cubic-bezier(0.3, 0.9, 0.3, 1),
			opacity 200ms ease-out;
	}
	.hand.shown {
		opacity: 1;
	}
	@media (prefers-reduced-motion: reduce) {
		.hand {
			display: none;
		}
	}
</style>
