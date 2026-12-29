<!--
	Poster for a text template. The colours sketch each preset's own look (they
	are artwork, not interface chrome). While previewed, the selected clip's
	poster sits behind the sample so the style is judged on the user's footage.
-->
<script lang="ts">
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { loadBundledFontStylesheet } from '#lib/themes/bundled-fonts.ts';
	import { selectedClipPosterUrl } from './gallery/selected-clip-poster';

	let {
		kind,
		eyebrow,
		title,
		subtitle,
		active = false
	}: {
		kind: string;
		eyebrow?: string;
		title: string;
		subtitle?: string;
		active?: boolean;
	} = $props();

	let backdrop = $state<string | null>(null);
	let request = 0;

	$effect(() => {
		if (kind === 'quote') {
			void loadBundledFontStylesheet('Playfair Display Variable').catch(() => undefined);
		}
	});

	$effect(() => {
		if (!active) {
			backdrop = null;
			return;
		}
		const current = ++request;
		void selectedClipPosterUrl().then((url) => {
			if (current === request && active) backdrop = url;
		});
	});
</script>

<span
	class="text-style-thumb"
	data-kind={kind}
	data-backdrop={backdrop ? true : undefined}
	style:background-image={backdrop ? `url("${backdrop}")` : undefined}
	aria-hidden="true"
>
	{#if kind === 'add'}
		<ProtectedIcon icon="editor-text" class="size-4 opacity-70" />
		<span class="title">{title}</span>
	{:else}
		{#if eyebrow}<span class="eyebrow">{eyebrow}</span>{/if}
		<span class="title">{title}</span>
		{#if subtitle}<span class="subtitle">{subtitle}</span>{/if}
	{/if}
</span>

<style>
	.text-style-thumb {
		display: flex;
		width: 100%;
		height: 100%;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		background: #020617;
		background-position: center;
		background-size: cover;
		padding: 0.35rem;
		color: white;
		line-height: 1;
		text-align: center;
	}
	.text-style-thumb[data-kind='add'] {
		gap: 0.3rem;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
	}
	.text-style-thumb[data-kind='add'] .title {
		font-size: 0.6rem;
		font-weight: 500;
	}
	.eyebrow {
		font-size: 0.4rem;
		font-weight: 700;
		letter-spacing: 0.1em;
		color: #fbbf24;
	}
	.title {
		font-size: 0.68rem;
		font-weight: 700;
	}
	.subtitle {
		margin-top: 0.15rem;
		font-size: 0.42rem;
		color: #cbd5e1;
	}
	[data-kind='lower-third'],
	[data-kind='speaker'] {
		align-items: flex-start;
		justify-content: flex-end;
		background-color: #111827;
		padding-inline: 0.5rem;
		text-align: start;
	}
	[data-kind='poster'] .title {
		font-size: 0.86rem;
		font-weight: 400;
		text-transform: uppercase;
		color: #fef3c7;
		text-shadow: 0 2px 8px #7f1d1d;
	}
	[data-kind='outline-pill'] .title,
	[data-kind='badge'] .title {
		border: 1px solid #38bdf8;
		border-radius: 999px;
		padding: 0.25rem 0.45rem;
		font-size: 0.46rem;
		letter-spacing: 0.08em;
	}
	[data-kind='cinematic'] .title {
		font-weight: 400;
		letter-spacing: 0.18em;
		color: #f8e6b8;
	}
	[data-kind='quote'] {
		background-color: #1f2937;
		font-family: 'Playfair Display Variable', serif;
		font-style: italic;
	}
	[data-kind='neon'] {
		background-color: #082f49;
		color: #67e8f9;
		text-shadow: 0 0 6px #22d3ee;
	}
	[data-kind='breaking'] .eyebrow,
	[data-kind='event'] .eyebrow {
		color: #fca5a5;
	}
	[data-kind='launch'] .eyebrow {
		color: #67e8f9;
	}
	[data-backdrop] .title,
	[data-backdrop] .subtitle,
	[data-backdrop] .eyebrow {
		text-shadow: 0 1px 4px rgb(0 0 0 / 70%);
	}
</style>
