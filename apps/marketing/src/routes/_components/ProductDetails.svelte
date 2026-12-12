<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { Button } from '@openpost/ui/components/button';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import { captures, captureSrcset } from '../_captures';
	import ThemeImage from './ThemeImage.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';

	const editors = [
		{
			key: 'image-editor',
			name: 'Image Editor',
			tone: 'lilac',
			title: 'Design images and carousels.',
			description: 'Keep each layer editable. Export the result or attach it to a post.',
			href: '/tools/social-media-image-editor',
			alt: 'The OpenPost Image Editor with a tram photo on the canvas and its tone controls',
			beta: false
		},
		{
			key: 'video-editor',
			name: 'Video Editor',
			tone: 'blue',
			title: 'Record and edit video.',
			description:
				'Capture your screen, camera, and mic. Cut clips and add captions on a multitrack timeline.',
			href: '/tools/social-media-video-editor',
			alt: 'The OpenPost Video Editor with a screen recording, a camera overlay and the timeline',
			beta: true
		}
	] as const;
</script>

<section
	id="product"
	class="product-details marketing-shell section-pad"
	aria-labelledby="studio-title"
>
	<div class="section-head" use:reveal>
		<h2 id="studio-title" class="section-heading">Free image and video editors.</h2>
		<p class="section-lead">Edit in your browser. No account, no watermark.</p>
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
					<!-- Size the whole image, including the part cropped out of the card. -->
					<ThemeImage
						lightSrc={captures[editor.key].light}
						darkSrc={captures[editor.key].dark}
						lightSrcset={captureSrcset(editor.key, 'light', 2880)}
						darkSrcset={captureSrcset(editor.key, 'dark', 2880)}
						sizes="auto, (max-width: 560px) calc((100vw - 4rem) / 0.3), (max-width: 860px) calc(200vw - 8rem), min(100vw, 72rem)"
						alt={editor.alt}
						loading="lazy"
						width={2880}
						height={1920}
					/>
				</div>
				<div class="editor-copy">
					<h3 id="{editor.key}-title">
						{editor.title}{#if editor.beta}<span class="tag">Beta</span>{/if}
					</h3>
					<p class="description">{editor.description}</p>
					<div class="actions">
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
	.product-details {
		scroll-margin-top: 4rem;
	}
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
	.tag {
		display: inline-block;
		margin-left: 0.625rem;
		padding: 0.2rem 0.6rem;
		border-radius: 999px;
		box-shadow: inset 0 0 0 1px color-mix(in oklch, currentColor 30%, transparent);
		font-size: 0.8125rem;
		font-weight: 550;
		line-height: 1.4;
		letter-spacing: normal;
		vertical-align: middle;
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
	.actions {
		display: grid;
		justify-items: start;
		gap: 0.625rem;
		margin-top: auto;
		padding-top: 1.75rem;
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
