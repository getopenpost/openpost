<script lang="ts">
	import { reveal } from '../motion/reveal';
	import EditorTile from './tiles/EditorTile.svelte';
	import InboxTile from './tiles/InboxTile.svelte';
	import ReachTile from './tiles/ReachTile.svelte';
	import TerminalTile from './tiles/TerminalTile.svelte';
	import WeekTile from './tiles/WeekTile.svelte';
	import WorkflowTile from './tiles/WorkflowTile.svelte';

	const extras = [
		{ label: 'Media library', href: 'https://openpo.st/docs/guides/media-library' },
		{
			label: 'Meme maker',
			href: 'https://openpo.st/docs/guides/media-library#add-media-to-a-post'
		},
		{ label: 'Auto repost', href: 'https://openpo.st/docs/workflows/runs#reposts' },
		{ label: 'AI writing', href: 'https://openpo.st/docs/guides/ideas' },
		{ label: 'Find people', href: 'https://openpo.st/docs/guides/find-people' },
		{ label: 'Teams and roles', href: 'https://openpo.st/docs/guides/workspaces' }
	];
</script>

<section id="features" class="around marketing-shell" aria-labelledby="features-title">
	<h2 id="features-title" use:reveal>Everything around the post.</h2>
	<div class="grid">
		<div class="wide"><WeekTile /></div>
		<div class="narrow"><InboxTile /></div>
		<div class="narrow"><ReachTile /></div>
		<div class="wide"><WorkflowTile /></div>
		<div class="full"><EditorTile /></div>
		<div class="narrow"><TerminalTile /></div>
		<div class="wide extras">
			<h3>Also in every plan</h3>
			<ul>
				{#each extras as extra (extra.label)}
					<li>
						<a class="focus-ring" href={extra.href} data-sveltekit-reload>{extra.label}</a>
					</li>
				{/each}
			</ul>
		</div>
	</div>
</section>

<style>
	.around {
		scroll-margin-top: 4rem;
		padding-block: clamp(5rem, 9vw, 8rem);
	}
	h2 {
		max-width: 12ch;
		margin-bottom: clamp(2rem, 4vw, 3.5rem);
		font-size: clamp(2.5rem, 6.4vw, 5.5rem);
		font-weight: 600;
		line-height: 0.95;
		letter-spacing: -0.045em;
		text-wrap: balance;
	}
	.grid {
		display: grid;
		gap: clamp(0.75rem, 1.4vw, 1.125rem);
	}
	.grid > div {
		min-width: 0;
	}
	@media (min-width: 900px) {
		.grid {
			grid-template-columns: repeat(12, minmax(0, 1fr));
		}
		.wide {
			grid-column: span 7;
		}
		.narrow {
			grid-column: span 5;
		}
		.full {
			grid-column: 1 / -1;
		}
	}
	.extras {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 1.5rem;
		padding: clamp(1.25rem, 2.4vw, 2rem);
		border-radius: 1rem;
		background: var(--marketing-section);
	}
	h3 {
		font-size: 1.0625rem;
		font-weight: 550;
		color: var(--muted-foreground);
	}
	.extras ul {
		display: flex;
		flex-wrap: wrap;
		column-gap: 1.25rem;
	}
	.extras a {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		border-radius: 0.375rem;
		font-size: clamp(1.625rem, 3vw, 2.5rem);
		font-weight: 600;
		letter-spacing: -0.035em;
		line-height: 1.15;
		transition: color 160ms var(--marketing-ease-out);
	}
	@media (hover: hover) and (pointer: fine) {
		.extras a:hover {
			color: var(--art-orange);
		}
	}
</style>
