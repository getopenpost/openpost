<script lang="ts">
	import { SocialPreview, createPreviewModel, type PreviewModel } from '@openpost/social-preview';
	import { reveal } from '../motion/reveal';

	/** One update, and the version each network gets. The posts are sample data. */
	const update = 'Twelve new cups came out of the kiln today. In the shop on Friday.';
	const identity = {
		displayName: 'Tejo Clay',
		handle: 'tejoclay',
		avatarUrl: '/assets/marketing/studio-cup-480.webp'
	};
	const photo = {
		id: 'cup',
		kind: 'image' as const,
		src: '/assets/marketing/studio-cup-480.webp',
		alt: 'A green ceramic cup on a studio workbench'
	};
	const text = (value: string) => [{ id: 'primary', text: value }];
	const versions: { channel: string; model: PreviewModel }[] = [
		{
			channel: 'X',
			model: createPreviewModel({
				platform: 'x',
				identity,
				segments: text(
					'Kiln’s open. Twelve new cups, no two the same green.\n\nIn the shop Friday, 10:00.'
				)
			})
		},
		{
			channel: 'Instagram',
			model: createPreviewModel({
				platform: 'instagram',
				identity,
				segments: text('Fresh out of the kiln. In the shop on Friday. #ceramics #handmade'),
				media: [{ ...photo, aspectRatio: 1 }]
			})
		},
		{
			channel: 'LinkedIn',
			model: createPreviewModel({
				platform: 'linkedin',
				identity,
				segments: text(
					'Twelve cups went into the kiln with the same glaze. Twelve different greens came out. Customers ask us to make them match, and we tell them this is the point.'
				),
				media: [
					{
						id: 'shelf',
						kind: 'image',
						src: '/assets/marketing/studio-shelf.webp',
						alt: 'Four green cups on a wooden shelf',
						aspectRatio: 1.5
					}
				]
			})
		}
	];

	let dealt = $state<boolean>();

	/** The posts come out from behind the update once, when the group is well on screen. */
	function deal(node: HTMLElement) {
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		if (node.getBoundingClientRect().top < innerHeight * 0.7) return;
		dealt = false;
		const observer = new IntersectionObserver(
			([entry]) => {
				if (!entry || (!entry.isIntersecting && entry.boundingClientRect.top > 0)) return;
				dealt = true;
				observer.disconnect();
			},
			{ threshold: 0.35 }
		);
		observer.observe(node);
		return { destroy: () => observer.disconnect() };
	}
</script>

<section class="versions marketing-shell" aria-labelledby="versions-title">
	<div class="head" use:reveal>
		<h2 id="versions-title" class="landing-title">
			Write it once, let each network get its own version
		</h2>
		<p>Short on X, the whole story on LinkedIn. Preview each one before it goes out.</p>
	</div>
	<div class="spread" class:waiting={dealt === false} class:dealt use:deal>
		<img
			class="photo"
			src="/assets/marketing/studio-hands.webp"
			srcset="/assets/marketing/studio-hands-960.webp 960w, /assets/marketing/studio-hands.webp 2400w"
			sizes="(max-width: 1300px) calc(100vw - 32px), 1248px"
			alt="A potter sets a finished green cup on a shelf"
			width="2400"
			height="1600"
			loading="lazy"
		/>
		<div class="posts">
			<div class="source">
				<p class="label">Example update</p>
				<p class="update">{update}</p>
				<img src={photo.src} alt="" width="480" height="320" loading="lazy" />
			</div>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<ul tabindex="0" aria-label="The same update on three channels">
				{#each versions as version, index (version.channel)}
					<li style:--index={index}>
						<span class="sr-only">{version.channel}</span>
						<div class="card" inert data-agent-exclude>
							<SocialPreview model={version.model} compact scheme="light" />
						</div>
					</li>
				{/each}
			</ul>
		</div>
	</div>
</section>

<style>
	.head {
		display: grid;
		justify-items: center;
		gap: 1rem;
		text-align: center;
	}
	h2 {
		max-width: 20ch;
	}
	.head p {
		max-width: 46ch;
		font-size: clamp(1.0625rem, 1.3vw, 1.1875rem);
		line-height: 1.55;
		color: var(--muted-foreground);
		text-wrap: balance;
	}
	.spread {
		margin-top: clamp(2rem, 4vw, 3.5rem);
	}
	.photo {
		width: 100%;
		height: auto;
		aspect-ratio: 4 / 3;
		border-radius: var(--landing-radius);
		object-fit: cover;
	}
	.posts {
		position: relative;
		margin-top: -5rem;
	}
	.source,
	.card {
		border-radius: 0.875rem;
		background: #fff;
		color: #1c1815;
		box-shadow:
			0 0 0 1px rgb(40 24 12 / 7%),
			0 1.25rem 2rem -1rem rgb(40 24 12 / 30%);
	}
	.source {
		width: min(100% - 2rem, 20rem);
		margin-inline: auto;
		padding: 1.125rem;
	}
	.label {
		font-size: 0.875rem;
		color: #6b625b;
	}
	.update {
		margin-top: 0.375rem;
		font-size: 1.125rem;
		font-weight: 500;
		line-height: 1.4;
		letter-spacing: -0.012em;
	}
	.source img {
		width: 100%;
		height: auto;
		margin-top: 0.875rem;
		border-radius: 0.5rem;
		aspect-ratio: 3 / 2;
		object-fit: cover;
	}
	ul {
		display: flex;
		align-items: start;
		gap: 1rem;
		margin-inline: -1rem;
		padding: 1.25rem 1rem 3rem;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
		scroll-padding-inline: 1rem;
		scrollbar-width: none;
	}
	ul:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	li {
		position: relative;
		flex: 0 0 min(76vw, 19rem);
		scroll-snap-align: start;
	}
	.card {
		overflow: hidden;
	}
	@media (min-width: 60rem) {
		.spread {
			position: relative;
			padding-bottom: 10rem;
		}
		.photo {
			aspect-ratio: 1.85;
		}
		.posts {
			position: absolute;
			inset: auto clamp(1.5rem, 3vw, 3rem) 0;
			display: grid;
			grid-template-columns: repeat(4, minmax(0, 1fr));
			align-items: end;
			gap: clamp(1rem, 1.8vw, 1.5rem);
			margin: 0;
		}
		.source {
			z-index: 1;
			width: auto;
			margin: 0 0 7.5rem;
		}
		ul {
			grid-column: 2 / -1;
			display: grid;
			grid-template-columns: repeat(3, minmax(0, 1fr));
			align-items: end;
			gap: inherit;
			margin: 0;
			padding: 0;
			overflow: visible;
		}
		li:nth-child(1) {
			margin-bottom: 5rem;
		}
		li:nth-child(2) {
			margin-bottom: 2rem;
		}
		li {
			transition:
				transform 900ms var(--marketing-ease-out) calc(var(--index) * 110ms),
				opacity 300ms ease-out calc(var(--index) * 110ms);
		}
		.waiting li {
			opacity: 0;
			transform: translate(calc((var(--index) + 1) * -100%), -2rem) rotate(-4deg);
			transition: none;
		}
	}
</style>
