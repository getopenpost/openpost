<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import ThemeImage from './ThemeImage.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';
	const editors = [
		{
			name: 'Image Editor',
			icon: 'image-editor',
			tone: 'lilac',
			title: 'An image you can keep editing.',
			description:
				'Layers, text, background removal, and color tools for one image or a whole carousel.',
			href: '/tools/social-media-image-editor',
			baseLight: '/assets/screenshots/image-canvas-detail-light.webp',
			baseDark: '/assets/screenshots/image-canvas-detail-dark.webp',
			detailLight: '/assets/screenshots/image-controls-detail-light.webp',
			detailDark: '/assets/screenshots/image-controls-detail-dark.webp',
			alt: 'An editable OpenPost design with a tram photo',
			detailAlt: 'The Image Editor tone controls'
		},
		{
			name: 'Video Editor',
			icon: 'video-editor',
			tone: 'blue',
			title: 'A recording, ready to share.',
			description:
				'Record your screen, camera, and mic, then cut and caption it on a multitrack timeline.',
			href: '/tools/social-media-video-editor',
			baseLight: '/assets/screenshots/video-preview-detail-light.webp',
			baseDark: '/assets/screenshots/video-preview-detail-dark.webp',
			detailLight: '/assets/screenshots/video-timeline-detail-light.webp',
			detailDark: '/assets/screenshots/video-timeline-detail-dark.webp',
			alt: 'A video frame in the OpenPost program monitor',
			detailAlt: 'The video timeline with its tracks, clip, and playhead'
		}
	];
</script>

<section
	id="product"
	class="product-details marketing-shell section-pad"
	aria-labelledby="studio-title"
>
	<div class="section-head" use:reveal>
		<h2 id="studio-title" class="section-heading">Make the media<br />right here.</h2>
		<p>Free browser editors. No account needed.<br />Export without watermarks.</p>
	</div>
	<div class="editors">
		{#each editors as editor, index (editor.icon)}
			<article class="editor" use:reveal={{ delay: index * STAGGER_MS, kind: 'fade' }}>
				<div data-dither-panel use:ditherSurface class="composition {editor.tone} {editor.icon}">
					<ThemeImage
						class="base"
						lightSrc={editor.baseLight}
						darkSrc={editor.baseDark}
						alt={editor.alt}
						loading="lazy"
						width={1200}
						height={800}
					/>
					<ThemeImage
						class="detail"
						lightSrc={editor.detailLight}
						darkSrc={editor.detailDark}
						alt={editor.detailAlt}
						loading="lazy"
						width={600}
						height={500}
					/>
				</div>
				<div class="editor-copy">
					<div class="feature-name">
						<img
							src={`/assets/brand/features/${editor.icon}.svg`}
							alt=""
							width="44"
							height="44"
							loading="lazy"
						/>
						<h3>{editor.name}</h3>
						{#if editor.icon === 'video-editor'}<span class="beta">Beta</span>{/if}
					</div>
					<h4>{editor.title}</h4>
					<p>{editor.description}</p>
					<a class="focus-ring" href={editor.href}
						>Open the {editor.name} <ArrowUpRight size={17} /></a
					>
					{#if editor.icon === 'video-editor'}<small
							>Use desktop Chromium for the full editor.</small
						>{/if}
				</div>
			</article>
		{/each}
	</div>
</section>

<style>
	.product-details {
		/* The section above already ends with a full band; keep one rhythm, not two. */
		padding-top: clamp(1.5rem, 3vw, 3rem);
	}
	.section-head {
		display: flex;
		justify-content: space-between;
		align-items: end;
		gap: 24px;
		margin-bottom: 36px;
	}
	p {
		font-size: 16px;
		line-height: 1.7;
		color: var(--muted-foreground);
		max-width: 52ch;
	}
	.editors {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 28px;
	}
	.composition {
		position: relative;
		overflow: hidden;
		border-radius: 14px;
		aspect-ratio: 1.45;
		isolation: isolate;
	}
	.lilac {
		background-color: var(--marketing-lilac);
	}
	.blue {
		background-color: var(--marketing-blue);
	}
	.composition :global(img) {
		position: absolute;
		object-fit: contain;
		height: auto;
		border-radius: 10px;
	}
	.composition :global(.detail) {
		box-shadow: 0 18px 40px -18px color-mix(in oklch, var(--foreground) 35%, transparent);
		transition: transform var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	/* The two layers settle in once: the base first, the detail card a beat later. */
	.editor:global([data-reveal='pending']) .composition :global(.base) {
		opacity: 0;
		transform: translateY(10px);
	}
	.editor:global([data-reveal='pending']) .composition :global(.detail) {
		opacity: 0;
		transform: translate(10px, 16px);
	}
	.editor:global([data-reveal='in']) .composition :global(.base),
	.editor:global([data-reveal='in']) .composition :global(.detail) {
		transition:
			opacity var(--marketing-reveal-duration, 600ms) var(--marketing-ease-out),
			transform var(--marketing-reveal-duration, 600ms) var(--marketing-ease-out);
		transition-delay: calc(var(--reveal-delay, 0ms) + 80ms);
	}
	.editor:global([data-reveal='in']) .composition :global(.detail) {
		transition-delay: calc(var(--reveal-delay, 0ms) + 220ms);
	}
	@media (hover: hover) and (pointer: fine) {
		.composition:hover :global(.detail) {
			transform: translateY(-4px);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.editor:global([data-reveal='pending']) .composition :global(.base),
		.editor:global([data-reveal='pending']) .composition :global(.detail) {
			transform: none;
		}
		.editor:global([data-reveal='in']) .composition :global(.base),
		.editor:global([data-reveal='in']) .composition :global(.detail) {
			transition: opacity 200ms ease;
		}
		.composition :global(.detail) {
			transition: none;
		}
		.composition:hover :global(.detail) {
			transform: none;
		}
	}
	.composition :global(.base) {
		width: 84%;
		top: 12%;
		left: 8%;
	}
	.image-editor :global(.base) {
		top: 16%;
	}
	.image-editor :global(.detail) {
		width: 42%;
		right: 8%;
		bottom: 12%;
	}
	.video-editor :global(.base) {
		width: 80%;
		left: 10%;
	}
	.video-editor :global(.detail) {
		width: 84%;
		left: 8%;
		bottom: 12%;
	}
	.editor-copy {
		padding: 24px 4px 0;
	}
	.feature-name {
		display: flex;
		align-items: center;
		gap: 12px;
		margin-bottom: 18px;
	}
	h3 {
		font-size: 18px;
		font-weight: 550;
	}
	h4 {
		font-size: 26px;
		line-height: 1.25;
		letter-spacing: -0.025em;
		font-weight: 550;
		margin-bottom: 12px;
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		margin-top: 14px;
		border-radius: 4px;
		font-size: 14px;
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 5px;
	}
	small {
		display: block;
		color: var(--muted-foreground);
		font-size: 12px;
		margin-top: 4px;
	}
	.beta {
		font-size: 12px;
		color: var(--muted-foreground);
	}
	@media (max-width: 760px) {
		.section-head {
			display: grid;
			gap: 20px;
		}
		.editors {
			grid-template-columns: minmax(0, 1fr);
			gap: 36px;
		}
		h4 {
			font-size: 24px;
		}
	}
</style>
