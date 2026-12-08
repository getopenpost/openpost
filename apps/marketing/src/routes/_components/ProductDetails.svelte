<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { Button } from '@openpost/ui/components/button';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import ThemeImage from './ThemeImage.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';

	const editors = [
		{
			key: 'image-editor',
			name: 'Image Editor',
			tone: 'lilac',
			title: 'Design an image you can keep editing.',
			description: 'Make one graphic or a whole carousel, then export it or attach it to a post.',
			chips: ['Layers and carousels', 'Background removal', 'Color grading'],
			href: '/tools/social-media-image-editor',
			light: '/assets/screenshots/image-editor-light.webp',
			dark: '/assets/screenshots/image-editor-dark.webp',
			alt: 'The OpenPost Image Editor with a tram photo on the canvas and its tone controls',
			beta: false
		},
		{
			key: 'video-editor',
			name: 'Video Editor',
			tone: 'blue',
			title: 'Record, cut and caption a video.',
			description: 'Capture your screen, camera and mic, then edit it on a multitrack timeline.',
			chips: ['Multitrack timeline', 'Captions', 'Cut by transcript'],
			href: '/tools/social-media-video-editor',
			light: '/assets/screenshots/video-editor-light.webp',
			dark: '/assets/screenshots/video-editor-dark.webp',
			alt: 'The OpenPost Video Editor with a screen recording, a camera overlay and the timeline',
			beta: true
		}
	];
</script>

<section
	id="product"
	class="product-details marketing-shell section-pad"
	aria-labelledby="studio-title"
>
	<div class="section-head" use:reveal>
		<h2 id="studio-title" class="section-heading">Make the media right here.</h2>
		<p class="section-lead">
			Both editors are free in your browser. No account, and no watermark on what you export.
		</p>
	</div>
	<div class="editors">
		{#each editors as editor, index (editor.key)}
			<article
				data-dither-panel
				use:ditherSurface
				class="editor {editor.tone} {editor.key}"
				aria-labelledby="{editor.key}-title"
				use:reveal={{ delay: index * STAGGER_MS, kind: 'rise' }}
			>
				<div class="capture">
					<ThemeImage
						lightSrc={editor.light}
						darkSrc={editor.dark}
						alt={editor.alt}
						loading="lazy"
						width={2880}
						height={1920}
					/>
				</div>
				<div class="editor-copy">
					<p class="tags">
						<span class="tag">Free. No account.</span>
						{#if editor.beta}<span class="tag tag--quiet">Beta</span>{/if}
					</p>
					<h3 id="{editor.key}-title">{editor.title}</h3>
					<p class="description">{editor.description}</p>
					<ul class="chips" aria-label="{editor.name} highlights">
						{#each editor.chips as chip (chip)}<li>{chip}</li>{/each}
					</ul>
					<div class="actions">
						{#if editor.beta}<small>Use desktop Chromium for the full editor.</small>{/if}
						<Button size="lg" class="marketing-cta" href={editor.href}
							>Open the {editor.name} <ArrowUpRight data-icon="inline-end" /></Button
						>
					</div>
				</div>
			</article>
		{/each}
	</div>
</section>

<style>
	.editors {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: clamp(1.5rem, 3vw, 2.5rem);
	}
	.editor {
		display: flex;
		flex-direction: column;
		min-width: 0;
		padding: clamp(1rem, 2.2vw, 1.75rem);
		border-radius: 1.5rem;
		isolation: isolate;
	}
	.lilac {
		background-color: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.blue {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}

	/*
	 * The capture is a full editor window; each card zooms into the region that explains it, so the
	 * interface text stays readable instead of shrinking a whole window into the card.
	 * --w: visible share of the image width, --x/--y: offsets as shares of the image, --ar: frame ratio.
	 */
	.capture {
		position: relative;
		overflow: hidden;
		aspect-ratio: var(--ar);
		border-radius: 0.875rem;
		border: 1px solid color-mix(in oklch, currentColor 14%, transparent);
		background: var(--card);
		box-shadow: 0 1.25rem 3rem -1.5rem color-mix(in oklch, var(--foreground) 40%, transparent);
	}
	.capture :global(img) {
		position: absolute;
		top: 0;
		left: 0;
		width: calc(100% / var(--w));
		max-width: none;
		height: auto;
		transform: translate(calc(var(--x) * -100%), calc(var(--y) * -100%));
	}
	.image-editor .capture {
		--w: 0.5;
		--x: 0.5;
		--y: 0.181;
		--ar: 1.3;
	}
	.video-editor .capture {
		--w: 0.52;
		--x: 0.23;
		--y: 0.045;
		--ar: 1.3;
	}

	.editor-copy {
		display: flex;
		flex: 1;
		flex-direction: column;
		align-items: flex-start;
		padding: clamp(1.5rem, 2.5vw, 2rem) clamp(0.25rem, 1vw, 0.75rem) 0.25rem;
	}
	.tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-bottom: 1rem;
	}
	.tag {
		padding: 0.25rem 0.625rem;
		border-radius: 999px;
		background: var(--background);
		color: var(--foreground);
		font-size: 0.8125rem;
		font-weight: 550;
		line-height: 1.4;
	}
	.tag--quiet {
		background: transparent;
		color: inherit;
		box-shadow: inset 0 0 0 1px color-mix(in oklch, currentColor 30%, transparent);
	}
	h3 {
		font-size: 1.75rem;
		line-height: 1.2;
		letter-spacing: -0.03em;
		font-weight: 550;
		text-wrap: balance;
	}
	.description {
		margin-top: 0.75rem;
		max-width: 46ch;
		font-size: 1.0625rem;
		line-height: 1.6;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin: 1.25rem 0 0;
		padding: 0;
		list-style: none;
	}
	.chips li {
		padding: 0.375rem 0.75rem;
		border-radius: 0.5rem;
		background: color-mix(in oklch, var(--background) 55%, transparent);
		font-size: 0.875rem;
		font-weight: 500;
	}
	.actions {
		display: grid;
		justify-items: start;
		gap: 0.625rem;
		margin-top: auto;
		padding-top: 1.75rem;
	}
	small {
		font-size: 0.8125rem;
		opacity: 0.85;
	}

	@media (max-width: 860px) {
		.editors {
			grid-template-columns: minmax(0, 1fr);
		}
	}
	/* On a phone the card is narrow: zoom further into one panel so its text stays legible. */
	@media (max-width: 560px) {
		.image-editor .capture {
			--w: 0.3;
			--x: 0.7;
			--y: 0.29;
			--ar: 0.963;
		}
		.video-editor .capture {
			--w: 0.33;
			--x: 0.39;
			--y: 0.2;
			--ar: 1;
		}
		h3 {
			font-size: 1.5rem;
		}
		.editor {
			border-radius: 1.25rem;
		}
	}
</style>
