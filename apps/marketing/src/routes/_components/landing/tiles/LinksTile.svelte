<script lang="ts">
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';

	/** Tejo Clay's cup post, with a different short link for each account. */
	const links = [
		{ platform: 'linkedin', name: 'LinkedIn', slug: 'k7Q2zp9eN', clicks: { 7: 64, 30: 152 } },
		{ platform: 'x', name: 'X', slug: 'm3V8Ky7r2', clicks: { 7: 24, 30: 83 } },
		{ platform: 'bluesky', name: 'Bluesky', slug: 'p9R4nf6Bw', clicks: { 7: 38, 30: 49 } }
	] as const;
	let days = $state<7 | 30>(30);
	const total = $derived(links.reduce((sum, link) => sum + link.clicks[days], 0));
</script>

<div class="report" data-agent-exclude>
	<div class="top">
		<p>
			<strong aria-live="polite"><bdi>{total} clicks</bdi></strong>
			Twelve new cups
		</p>
		<div role="group" aria-label="Sample click report">
			{#each [7, 30] as const as period (period)}
				<button
					type="button"
					aria-label="Last {period} days"
					aria-pressed={days === period}
					onclick={() => (days = period)}>{period}d</button
				>
			{/each}
		</div>
	</div>
	<ul>
		{#each links as link (link.platform)}
			<li>
				<PostizSocialLogo platform={link.platform} />
				<div>{link.name}<bdi>go.tejo.pt/<wbr />{link.slug}</bdi></div>
				<span class="bar" style:--share={link.clicks[days] / total}></span>
				<span>{link.clicks[days]}</span>
			</li>
		{/each}
	</ul>
	<p>Sample data</p>
</div>

<style>
	.report {
		display: grid;
		grid-template-rows: auto 1fr auto;
		height: 100%;
		padding: 0.875rem min(1rem, 5%) 0.625rem;
		font-variant-numeric: tabular-nums;
		container-type: inline-size;
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: start;
		justify-content: space-between;
		gap: 0.5rem;
		padding-block-end: 0.75rem;
	}
	strong {
		display: block;
		font-size: 1.875rem;
		font-weight: 550;
		line-height: 1.1;
		letter-spacing: -0.03em;
		color: var(--foreground);
	}
	p,
	li bdi,
	button {
		font-size: 0.8125rem;
		font-weight: 400;
		color: var(--muted-foreground);
	}
	[role='group'] {
		display: flex;
	}
	button {
		min-inline-size: 2.75rem;
		min-block-size: 2rem;
		border-radius: 0.5rem;
		font-weight: 500;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		button {
			min-block-size: max(44px, 2rem);
		}
	}
	button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
		color: var(--foreground);
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	ul {
		display: grid;
		grid-template-rows: repeat(3, 1fr);
		margin-block-end: 0.5rem;
		border-block-end: 1px solid var(--border);
	}
	li {
		display: grid;
		grid-template-columns: auto 10rem 1fr 2rem;
		align-items: center;
		gap: 0.75rem;
		border-block-start: 1px solid var(--border);
		font-size: 0.9375rem;
		font-weight: 550;
	}
	li :global(img) {
		width: 1.5rem;
		border-radius: 0.375rem;
	}
	li bdi {
		display: block;
		overflow-wrap: anywhere;
	}
	span {
		text-align: end;
	}
	.bar {
		block-size: 0.5rem;
		border-radius: 0.25rem;
		background: var(--primary);
		transform: scaleX(var(--share));
		transform-origin: left;
	}
	.bar:dir(rtl) {
		transform-origin: right;
	}
	@media (prefers-reduced-motion: no-preference) {
		.report:not(:has(:focus-visible)) .bar {
			transition: transform 220ms var(--marketing-ease-out);
		}
	}
	@container (max-width: 20rem) {
		li {
			grid-template-columns: auto 1fr auto;
			gap: 0.5rem;
		}
		.bar {
			display: none;
		}
		strong {
			font-size: 1.25rem;
		}
	}
	@container (max-width: 12.5rem) {
		.top {
			gap: 0.25rem;
			padding-block-end: 0.375rem;
			line-height: 1.2;
		}
		li {
			grid-template-columns: 1fr auto;
			align-content: center;
			gap: 0;
			line-height: 1.25;
		}
		li div {
			display: contents;
		}
		li bdi {
			grid-column: 1 / -1;
			grid-row: 2;
			justify-self: start;
		}
		li :global(img) {
			display: none;
		}
	}
</style>
