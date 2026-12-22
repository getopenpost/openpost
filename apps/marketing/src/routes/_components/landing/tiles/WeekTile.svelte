<script lang="ts">
	import { ditherMask } from '@openpost/dither/engine';
	import Check from '@lucide/svelte/icons/check';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';
	import Tile from './Tile.svelte';

	const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const rows = 3;
	// Column, row and channel of each post, in the order they drop in.
	const posts = [
		{ day: 0, row: 2, platform: 'linkedin' },
		{ day: 2, row: 2, platform: 'instagram' },
		{ day: 1, row: 2, platform: 'x' },
		{ day: 4, row: 2, platform: 'youtube' },
		{ day: 3, row: 2, platform: 'bluesky' },
		{ day: 2, row: 1, platform: 'threads' },
		{ day: 6, row: 2, platform: 'facebook' },
		{ day: 0, row: 1, platform: 'mastodon' },
		{ day: 4, row: 1, platform: 'tiktok' },
		{ day: 5, row: 2, platform: 'discord' },
		{ day: 3, row: 1, platform: 'linkedin' }
	] as const;
	const texture = ditherMask(3 / 16, { cell: 3 });

	const FILL_STEPS = 8;
	let step = $state(FILL_STEPS);
	let running = $state(false);
	/** Days before this one have published. Starts after the week has filled. */
	const today = $derived(step - FILL_STEPS);
	let timer: ReturnType<typeof setInterval> | undefined;

	function onlive(live: boolean) {
		clearInterval(timer);
		running = live;
		if (!live) return;
		step = 0;
		timer = setInterval(() => (step = step >= FILL_STEPS + days.length + 1 ? 0 : step + 1), 620);
	}
</script>

<Tile
	id="tile-week"
	title="Fill the week."
	text="Pick a time, or drop a post into the next free slot."
	href="https://openpo.st/docs/guides/scheduling"
	link="Plan your publishing"
	tone="violet"
	{onlive}
>
	<div class="week" style:--texture={texture} aria-hidden="true">
		{#each days as day, column (day)}
			<div class="day" class:today={today === column} class:past={running && today > column}>
				<span>{day}</span>
				{#each { length: rows } as _, row (row)}
					{@const index = posts.findIndex((post) => post.day === column && post.row === row)}
					<div class="slot">
						{#if index >= 0}
							<div class="post" class:in={step > index * 0.6} style:--wait="{(index % 3) * 70}ms">
								<PostizSocialLogo platform={posts[index].platform} />
								<b><Check size={13} strokeWidth={3.5} /></b>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/each}
	</div>
</Tile>

<style>
	.week {
		position: absolute;
		inset: auto clamp(1rem, 2.4vw, 2rem) 0;
		display: grid;
		grid-template-columns: repeat(7, minmax(0, 1fr));
		gap: clamp(0.25rem, 0.8vw, 0.625rem);
	}
	.day {
		display: grid;
		gap: clamp(0.25rem, 0.8vw, 0.625rem);
		padding: 0.5rem clamp(0.1rem, 0.5vw, 0.4rem) 1.25rem;
		border-radius: 0.75rem 0.75rem 0 0;
		text-align: center;
		font-size: clamp(0.75rem, 1vw, 0.875rem);
		font-weight: 550;
		transition: background-color 320ms var(--marketing-ease-out);
	}
	.day > span {
		padding-block: 0.125rem;
		border-radius: 0.375rem;
		background: #5a41b4;
		transition:
			background-color 320ms var(--marketing-ease-out),
			color 320ms var(--marketing-ease-out);
	}
	.today {
		background: color-mix(in oklab, #fffaf0 26%, transparent);
	}
	.today > span {
		background: #fffaf0;
		color: #2a1a66;
	}
	.slot {
		position: relative;
		aspect-ratio: 1;
		border-radius: 24%;
		background: color-mix(in oklab, #2a1a66 44%, transparent);
	}
	.slot::before {
		position: absolute;
		inset: 0;
		border-radius: inherit;
		background: #cbbcff;
		mask-image: var(--texture);
		content: '';
		opacity: 0.55;
	}
	.post {
		position: absolute;
		inset: 0;
		opacity: 0;
		transform: translateY(-15rem) rotate(-14deg);
	}
	.post.in {
		opacity: 1;
		transform: none;
		transition:
			transform 620ms
				linear(
					0,
					0.063,
					0.25 18.2%,
					1 36.4%,
					0.89 45.5%,
					0.86 50%,
					0.89 54.5%,
					1 63.6%,
					0.97 72.7%,
					1 81.8%,
					1
				)
				var(--wait),
			opacity 60ms linear var(--wait);
	}
	.post :global(img) {
		width: 100%;
		height: 100%;
		border-radius: 24%;
	}
	b {
		position: absolute;
		inset: auto -12% -12% auto;
		display: grid;
		place-items: center;
		width: 1.375rem;
		height: 1.375rem;
		border-radius: 999px;
		background: #b8f0c8;
		color: #0d3a24;
		transform: scale(0);
		transition: transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
	}
	.past b {
		transform: none;
	}
	@media (prefers-reduced-motion: reduce) {
		.post {
			opacity: 1;
			transform: none;
		}
	}
</style>
