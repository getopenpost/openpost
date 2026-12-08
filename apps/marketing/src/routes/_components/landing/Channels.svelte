<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import PlatformGlyph from '../PlatformGlyph.svelte';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import { availableChannelCount, pendingCertificationTag, platforms } from '../../_marketing';

	const groups = [
		{
			name: 'Social networks',
			tone: 'mint',
			slugs: [
				'instagram',
				'facebook',
				'linkedin',
				'x',
				'threads',
				'bluesky',
				'pinterest',
				'googlebusiness'
			]
		},
		{ name: 'Video', tone: 'blue', slugs: ['youtube', 'tiktok', 'peertube'] },
		{ name: 'The fediverse', tone: 'lilac', slugs: ['mastodon', 'pixelfed', 'lemmy', 'piefed'] },
		{ name: 'Chat and code', tone: 'blue', slugs: ['discord', 'telegram', 'devnull'] }
	].map((group) => ({
		...group,
		channels: group.slugs.flatMap((slug) => platforms.filter((platform) => platform.slug === slug))
	}));
	// Every channel belongs to exactly one group; a new channel lands in "More" until it is placed.
	const grouped = new Set(groups.flatMap((group) => group.slugs));
	const ungrouped = platforms.filter((platform) => !grouped.has(platform.slug));
	if (ungrouped.length) groups.push({ name: 'More', tone: 'mint', slugs: [], channels: ungrouped });
</script>

<section class="marketing-shell section-pad" aria-labelledby="channels-title">
	<div class="section-head" use:reveal>
		<h2 id="channels-title" class="section-heading">
			{availableChannelCount} channels. One queue.
		</h2>
		<p class="section-lead">
			Schedule to the networks your audience uses, from Instagram to Mastodon, without switching
			apps.
		</p>
	</div>
	<div class="wall">
		{#each groups as group, index (group.name)}
			<div
				class="group {group.tone}"
				data-dither-panel
				use:ditherSurface
				use:reveal={{ delay: index * STAGGER_MS, kind: 'fade' }}
			>
				<h3>{group.name}</h3>
				<ul>
					{#each group.channels as channel (channel.slug)}
						{@const pending = channel.tag === pendingCertificationTag}
						<li>
							<a href={`/platforms/${channel.slug}`} class="chip focus-ring" class:pending>
								<PlatformGlyph platform={channel.short} class="size-5 shrink-0" />
								<span class="name">{channel.name}</span>
								{#if pending}<span class="tag">{channel.tag}</span>{/if}
							</a>
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</div>
	<a href="/platforms" class="focus-ring marketing-link all-link"
		>See platform support <ArrowRight size={16} aria-hidden="true" /></a
	>
</section>

<style>
	.wall {
		display: grid;
		grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
		gap: 16px;
	}
	.group {
		display: grid;
		align-content: start;
		gap: 14px;
		padding: 20px 20px 22px;
		border-radius: 16px;
	}
	.group:first-child {
		grid-row: span 3;
	}
	.mint {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.blue {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.lilac {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	h3 {
		font-size: 14px;
		font-weight: 600;
		letter-spacing: 0.01em;
	}
	ul {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 10px;
		min-height: 44px;
		padding: 0 16px 0 12px;
		border: 1px solid color-mix(in oklch, currentColor 14%, transparent);
		border-radius: 999px;
		background: var(--background);
		color: var(--foreground);
		font-size: 16px;
		font-weight: 500;
		transition:
			transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out),
			border-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.chip :global(svg) {
		color: currentColor;
	}
	.chip:active {
		transform: scale(0.97);
	}
	.chip.pending {
		flex-wrap: wrap;
		row-gap: 0;
		padding-block: 6px;
		border-style: dashed;
		background: color-mix(in oklch, var(--background) 60%, transparent);
	}
	.tag {
		flex-basis: 100%;
		padding-left: 30px;
		font-size: 13px;
		font-weight: 450;
		line-height: 1.3;
		color: var(--muted-foreground);
	}
	.all-link {
		margin-top: 20px;
		font-size: 16px;
		font-weight: 550;
	}
	@media (hover: hover) and (pointer: fine) {
		.chip:hover {
			transform: translateY(-2px);
			border-color: currentColor;
		}
		.chip:active {
			transform: scale(0.97);
		}
	}
	@media (max-width: 720px) {
		.wall {
			grid-template-columns: minmax(0, 1fr);
			gap: 12px;
		}
		.group {
			padding: 16px;
		}
		.group:first-child {
			grid-row: auto;
		}
		.chip {
			padding-inline: 10px 14px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.chip {
			transition: none;
		}
	}
</style>
