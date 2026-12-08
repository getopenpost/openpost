<script lang="ts">
	import { ArrowRight, ArrowUpRight, Search } from '@lucide/svelte';
	import { ditherSurface } from '@openpost/dither';
	import { Input } from '@openpost/ui/components/input';
	import { Button } from '@openpost/ui/components/button';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import { captures, captureSrcset } from '../_captures';
	import ToolThumbnail from './ToolThumbnail.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';
	import { tools, getToolCategory } from '../_marketing';

	type Tool = (typeof tools)[number];

	const summaries = new Map<string, string>([
		['background-remover', 'Erase the background and download a transparent PNG.'],
		['image-color-picker', 'Pick a color, copy its code, or extract a palette.'],
		['paste-image', 'Paste an image from your clipboard and save it as a file.'],
		['logo-maker', 'Choose an icon and colors. Download a PNG or SVG.'],
		['quick-cut', 'Trim and join clips without re-encoding.'],
		['video-compressor', 'Reduce bitrate or resolution and compare the size.'],
		['remove-audio-from-video', 'Remove the soundtrack and download a silent clip.'],
		['extract-audio-from-video', 'Save the soundtrack of a video as audio.'],
		['media-info', 'Check codecs, dimensions, duration and channels.']
	]);

	/* The two editors lead the page with real captures. */
	const featured = [
		{
			slug: 'social-media-image-editor',
			label: 'Image editor',
			image: 'image-editor' as const,
			tone: 'mint',
			alt: 'The OpenPost image editor with a social post design on the canvas'
		},
		{
			slug: 'social-media-video-editor',
			label: 'Video editor',
			image: 'video-editor' as const,
			tone: 'blue',
			alt: 'The OpenPost video editor with a clip on the timeline'
		}
	] as const;
	const featuredTools = featured.map((item) => ({
		...item,
		tool: tools.find((tool) => tool.slug === item.slug)!
	}));

	/* A converter changes one file format into another; they read best as a compact index. */
	const isConverter = (slug: string) =>
		/^[a-z0-9]+-to-[a-z0-9]+$/.test(slug) || slug.endsWith('-converter');
	const rest = tools.filter((tool) => !featured.some((item) => item.slug === tool.slug));

	const jobs = ['All tools', 'Write', 'Previews', 'Media', 'Convert', 'Extensions'] as const;
	type Job = (typeof jobs)[number];
	function jobOf(tool: Tool): Exclude<Job, 'All tools'> {
		const category = getToolCategory(tool.slug);
		if (category === 'Extensions') return 'Extensions';
		if (category === 'Previews') return 'Previews';
		if (category === 'Writing & planning') return 'Write';
		return isConverter(tool.slug) ? 'Convert' : 'Media';
	}
	const formatGroups = [
		{
			label: 'Images',
			match: (tool: Tool) =>
				getToolCategory(tool.slug) === 'Convert' || getToolCategory(tool.slug) === 'Images'
		},
		{
			label: 'Video',
			match: (tool: Tool) => getToolCategory(tool.slug) === 'Video'
		},
		{
			label: 'Audio',
			match: (tool: Tool) => getToolCategory(tool.slug) === 'Audio'
		}
	];

	let job = $state<Job>('All tools');
	let query = $state('');
	const visible = $derived(
		rest.filter(
			(tool) =>
				(job === 'All tools' || jobOf(tool) === job) &&
				`${tool.name} ${tool.slug.replaceAll('-', ' ')} ${tool.description} ${summaries.get(tool.slug) ?? ''}`
					.toLowerCase()
					.includes(query.trim().toLowerCase())
		)
	);
	const inJob = (name: Job) => visible.filter((tool) => jobOf(tool) === name);
	const leadPreview = 'post-preview-generator';
	/* "LinkedIn post preview" shows as "LinkedIn"; the full name stays in the link text. */
	const shortName = (name: string) => name.replace(/ post preview$/, '');
	const formatName = (tool: Tool) =>
		/-to-/.test(tool.slug) ? tool.name : tool.name.replace(/^./, (letter) => letter.toUpperCase());
</script>

<div class="tools-page marketing-shell">
	<PageHero align="start" titleId="tools-title">
		{#snippet title()}Free tools.<br /><HeroAccent>No account needed.</HeroAccent>{/snippet}
		{#snippet lead()}
			<p>
				Edit an image or a video, preview a post, or split a thread. Media tools run on your device,
				with no watermark or paid download.
			</p>
		{/snippet}
	</PageHero>

	<section class="featured" aria-label="Free editors">
		{#each featuredTools as item, index (item.slug)}
			<a
				class="feature focus-ring {item.tone}"
				href={`/tools/${item.slug}`}
				data-dither-panel
				use:ditherSurface
				use:reveal={{ delay: index * STAGGER_MS, kind: 'rise' }}
			>
				<div class="feature-copy">
					<span class="feature-tag">Free. No account.</span>
					<h2>{item.label}</h2>
					<p>{item.tool.description}</p>
					<span class="feature-link"
						>Open the {item.label.toLowerCase()}
						<ArrowRight size={18} aria-hidden="true" /></span
					>
				</div>
				<div class="feature-shot">
					<ThemeImage
						lightSrc={captures[item.image].light}
						darkSrc={captures[item.image].dark}
						lightSrcset={captureSrcset(item.image, 'light', 2880)}
						darkSrcset={captureSrcset(item.image, 'dark', 2880)}
						sizes="(max-width: 760px) 170vw, 60rem"
						alt={item.alt}
						loading="lazy"
						fetchpriority={index === 0 ? 'high' : undefined}
						width={2880}
						height={1920}
					/>
				</div>
			</a>
		{/each}
	</section>

	<div class="controls">
		<div class="search-field">
			<Search size={18} aria-hidden="true" /><Input
				aria-label="Search free tools"
				type="search"
				bind:value={query}
				placeholder="Search tools, formats, or tasks"
			/>
		</div>
		<div class="jobs" role="group" aria-label="Filter tools by job">
			{#each jobs as item (item)}
				<Button
					class="focus-ring"
					variant={job === item ? 'secondary' : 'ghost'}
					aria-pressed={job === item}
					onclick={() => (job = item)}>{item}</Button
				>
			{/each}
		</div>
		<p class="count" role="status">
			{visible.length}
			{visible.length === 1 ? 'tool' : 'tools'}
		</p>
	</div>

	{#if inJob('Write').length}
		<section class="group" aria-labelledby="write-title">
			<div class="group-head">
				<h2 id="write-title">Write and plan</h2>
				<p>Shape the words, the links and the timing.</p>
			</div>
			<div class="grid-write grid">
				{#each inJob('Write') as tool (tool.slug)}
					{@render card(tool)}
				{/each}
			</div>
		</section>
	{/if}

	{#if inJob('Previews').length}
		{@const previews = inJob('Previews')}
		{@const lead = previews.find((tool) => tool.slug === leadPreview)}
		<section class="group" aria-labelledby="previews-title">
			<div class="group-head">
				<h2 id="previews-title">Preview before you post</h2>
				<p>See the post the way each network will show it.</p>
			</div>
			{#if lead}
				<a class="preview-lead focus-ring" href={`/tools/${lead.slug}`}>
					<div class="preview-lead-visual">
						<ToolThumbnail slug={lead.slug} />
					</div>
					<div>
						<h3>{lead.name}</h3>
						<p>{lead.description}</p>
					</div>
					<ArrowRight class="preview-lead-arrow" size={20} aria-hidden="true" />
				</a>
			{/if}
			<ul class="grid-networks grid">
				{#each previews.filter((tool) => tool.slug !== leadPreview) as tool (tool.slug)}
					<li>
						<a class="network focus-ring" href={`/tools/${tool.slug}`}>
							<span class="network-glyph"><ToolThumbnail slug={tool.slug} /></span>
							<span>{shortName(tool.name)}<span class="sr-only"> post preview</span></span>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if inJob('Media').length}
		<section class="group" aria-labelledby="media-title">
			<div class="group-head">
				<h2 id="media-title">Fix an image, clip or sound</h2>
				<p>Quick jobs that run in your browser. Your files stay on your device.</p>
			</div>
			<div class="grid-media grid">
				{#each inJob('Media') as tool (tool.slug)}
					{@render card(tool)}
				{/each}
			</div>
		</section>
	{/if}

	{#if inJob('Convert').length}
		<section class="group" aria-labelledby="convert-title">
			<div class="group-head">
				<h2 id="convert-title">Convert a file</h2>
				<p>Change the format a network or an app asks for.</p>
			</div>
			<div class="formats">
				{#each formatGroups as format (format.label)}
					{@const entries = inJob('Convert').filter(format.match)}
					{#if entries.length}
						<div class="format-row">
							<h3>{format.label}</h3>
							<ul>
								{#each entries as tool (tool.slug)}
									<li>
										<a
											class="format focus-ring"
											class:general={!/-to-/.test(tool.slug)}
											href={`/tools/${tool.slug}`}
										>
											{formatName(tool)}
										</a>
									</li>
								{/each}
							</ul>
						</div>
					{/if}
				{/each}
			</div>
		</section>
	{/if}

	{#if inJob('Extensions').length}
		<section class="group" id="extensions" aria-labelledby="extensions-title">
			<div class="group-head">
				<h2 id="extensions-title">Browser extensions</h2>
				<p>Small helpers for the sites you already use.</p>
			</div>
			<div class="grid-extensions grid">
				{#each inJob('Extensions') as tool (tool.slug)}
					{@render card(tool)}
				{/each}
			</div>
		</section>
	{/if}

	{#if !visible.length}
		<div class="empty">
			<h2>No tools match that search.</h2>
			<p>Try a format such as PNG, or choose another job.</p>
			<Button
				variant="outline"
				onclick={() => {
					query = '';
					job = 'All tools';
				}}>Show all tools</Button
			>
		</div>
	{/if}

	<section class="continue" aria-labelledby="continue-title" use:reveal>
		<div>
			<h2 id="continue-title">Continue in OpenPost.</h2>
			<p>Edit the media, write the post and schedule it for every channel in one workspace.</p>
		</div>
		<a class="focus-ring marketing-link" href="/#features"
			>See what OpenPost does <ArrowUpRight size={16} aria-hidden="true" /></a
		>
	</section>
</div>

{#snippet card(tool: Tool)}
	<a class="card focus-ring" href={`/tools/${tool.slug}`}>
		<div class="card-visual"><ToolThumbnail slug={tool.slug} /></div>
		<div class="card-copy">
			<h3>{tool.name}</h3>
			<p>{summaries.get(tool.slug) ?? tool.description}</p>
		</div>
	</a>
{/snippet}

<style>
	.tools-page {
		padding-bottom: clamp(56px, 8vw, 96px);
	}

	/* Featured editors */
	.featured {
		display: grid;
		gap: clamp(16px, 2.5vw, 32px);
		margin-bottom: clamp(48px, 6vw, 72px);
	}
	.feature {
		position: relative;
		display: grid;
		grid-template-rows: auto 1fr;
		overflow: hidden;
		border-radius: 20px;
		isolation: isolate;
	}
	.feature.mint {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.feature.blue {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.feature-copy {
		position: relative;
		z-index: 1;
		display: grid;
		justify-items: start;
		gap: 10px;
		padding: clamp(24px, 3vw, 36px) clamp(24px, 3vw, 36px) 24px;
	}
	.feature-tag {
		font-size: 13px;
		font-weight: 600;
		letter-spacing: 0.01em;
	}
	.feature h2 {
		font-size: clamp(28px, 3vw, 36px);
		font-weight: 550;
		line-height: 1.1;
		letter-spacing: -0.03em;
	}
	.feature-copy p {
		max-width: 40ch;
		font-size: 17px;
		line-height: 1.55;
	}
	.feature-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 15px;
		font-weight: 600;
		text-decoration: underline;
		text-underline-offset: 5px;
	}
	/* The capture bleeds off the bottom right so its interface text stays large. */
	.feature-shot {
		position: relative;
		z-index: 1;
		align-self: end;
		margin-left: clamp(24px, 3vw, 36px);
		height: clamp(220px, 26vw, 340px);
		overflow: hidden;
		border-radius: 12px 0 0 0;
		box-shadow: 0 1.25rem 3rem color-mix(in oklch, var(--foreground) 14%, transparent);
	}
	.feature-shot :global(img) {
		display: block;
		width: 170%;
		max-width: none;
		height: auto;
	}
	@media (hover: hover) and (pointer: fine) {
		.feature-shot {
			transition: transform var(--theme-duration-slow) var(--marketing-ease-out);
		}
		.feature:hover .feature-shot {
			transform: translateY(-4px);
		}
	}
	.feature:active .feature-shot {
		transform: scale(0.99);
	}
	@media (min-width: 900px) {
		.featured {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}

	/* Search and filters */
	.controls {
		display: grid;
		gap: 12px;
		padding-block: 20px;
		border-block: 1px solid var(--border);
	}
	.search-field {
		display: flex;
		align-items: center;
		gap: 12px;
		max-width: 520px;
	}
	.search-field :global(svg) {
		flex-shrink: 0;
		color: var(--muted-foreground);
	}
	.jobs {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.jobs :global(button:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 4px;
	}
	.count {
		font-size: 13px;
		color: var(--muted-foreground);
	}
	@media (max-width: 599px) {
		/* On a phone the capture is too small to read and pushes the tool list down, so the two
		   editors become compact cards. The images are lazy, so a phone never downloads them. */
		.feature-shot {
			display: none;
		}
		.jobs {
			flex-wrap: nowrap;
			overflow-x: auto;
			scrollbar-width: none;
			margin-inline: -6px;
			padding: 6px;
		}
		.jobs::-webkit-scrollbar {
			display: none;
		}
		.jobs :global(button) {
			flex: none;
		}
	}

	/* Groups */
	.group {
		padding-top: clamp(40px, 5vw, 64px);
	}
	.group-head {
		display: grid;
		gap: 6px;
		margin-bottom: 24px;
	}
	.group-head h2 {
		font-size: clamp(24px, 2.4vw, 30px);
		font-weight: 550;
		line-height: 1.2;
		letter-spacing: -0.025em;
	}
	.group-head p {
		font-size: 16px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}

	/* Explicit columns per breakpoint, chosen so the default lists fill every row:
	   write 6, media 9, networks 18, extensions 2. */
	.grid {
		display: grid;
		gap: 16px;
		grid-template-columns: minmax(0, 1fr);
	}
	.grid-networks {
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 10px;
	}
	@media (min-width: 640px) {
		.grid-write,
		.grid-extensions {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.grid-media,
		.grid-networks {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (min-width: 960px) {
		.grid {
			gap: 24px;
		}
		.grid-write {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.grid-networks {
			grid-template-columns: repeat(6, minmax(0, 1fr));
			gap: 12px;
		}
	}

	.card {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--background);
		transition:
			border-color var(--theme-duration-normal) var(--marketing-ease-out),
			transform var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.card:hover {
		border-color: var(--muted-foreground);
	}
	.card:active {
		transform: scale(0.99);
	}
	.card-visual {
		height: 168px;
		overflow: hidden;
	}
	.grid-extensions .card-visual {
		height: clamp(200px, 22vw, 280px);
	}
	.card-copy {
		padding: 18px 20px 20px;
	}
	.card h3,
	.preview-lead h3 {
		font-size: 17px;
		font-weight: 600;
		line-height: 1.35;
	}
	.card p,
	.preview-lead p {
		margin-top: 6px;
		font-size: 15px;
		line-height: 1.55;
		color: var(--muted-foreground);
	}
	@media (max-width: 639px) {
		.grid-write .card,
		.grid-media .card {
			display: grid;
			grid-template-columns: 72px minmax(0, 1fr);
			align-items: center;
			gap: 14px;
			padding: 14px;
		}
		.grid-write .card-visual,
		.grid-media .card-visual {
			width: 72px;
			height: 72px;
			border-radius: 8px;
		}
		.grid-write .card-copy,
		.grid-media .card-copy {
			padding: 0;
		}
		.card h3 {
			font-size: 16px;
		}
	}

	.preview-lead {
		display: grid;
		grid-template-columns: 72px minmax(0, 1fr) auto;
		align-items: center;
		gap: 16px 20px;
		margin-bottom: 16px;
		padding: 16px 20px;
		border-radius: 14px;
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.preview-lead p {
		color: inherit;
		opacity: 0.85;
	}
	.preview-lead-visual {
		width: 72px;
		height: 72px;
		overflow: hidden;
		border-radius: 10px;
	}
	@media (max-width: 479px) {
		.preview-lead {
			grid-template-columns: 56px minmax(0, 1fr);
		}
		.preview-lead-visual {
			width: 56px;
			height: 56px;
		}
		.preview-lead :global(.preview-lead-arrow) {
			display: none;
		}
	}

	.network {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 56px;
		padding: 8px 12px 8px 8px;
		border: 1px solid var(--border);
		border-radius: 12px;
		font-size: 15px;
		font-weight: 550;
		line-height: 1.25;
		overflow-wrap: anywhere;
		transition: border-color var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.network:hover {
		border-color: var(--muted-foreground);
	}
	.network-glyph {
		flex: none;
		width: 40px;
		height: 40px;
		overflow: hidden;
		border-radius: 8px;
	}

	/* Converters: one row per medium, links wrap like an index. */
	.formats {
		display: grid;
		border-top: 1px solid var(--border);
	}
	.format-row {
		display: grid;
		gap: 12px;
		padding-block: 18px;
		border-bottom: 1px solid var(--border);
	}
	.format-row h3 {
		font-size: 15px;
		font-weight: 600;
	}
	.format-row ul {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.format {
		display: inline-flex;
		align-items: center;
		min-height: 40px;
		padding-inline: 14px;
		border: 1px solid var(--border);
		border-radius: 999px;
		font-size: 15px;
		transition: border-color var(--theme-duration-normal) var(--marketing-ease-out);
	}
	.format:hover {
		border-color: var(--muted-foreground);
	}
	.format.general {
		background: var(--marketing-section);
		font-weight: 600;
	}
	@media (pointer: coarse) {
		.format {
			min-height: 44px;
		}
	}
	@media (min-width: 768px) {
		.format-row {
			grid-template-columns: 120px minmax(0, 1fr);
			align-items: baseline;
		}
	}

	.empty {
		padding-block: 40px;
	}
	.empty h2 {
		font-size: 22px;
		font-weight: 600;
	}
	.empty p {
		margin-block: 12px 24px;
		color: var(--muted-foreground);
	}

	/* A short handoff; the site-wide call to action follows it. */
	.continue {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px 32px;
		margin-top: clamp(48px, 6vw, 72px);
		padding: 24px clamp(20px, 3vw, 32px);
		border-radius: 16px;
		background: var(--marketing-section);
	}
	.continue h2 {
		font-size: 22px;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	.continue p {
		margin-top: 4px;
		font-size: 16px;
		line-height: 1.55;
		color: var(--muted-foreground);
	}

	@media (prefers-reduced-motion: reduce) {
		.feature-shot,
		.card,
		.network,
		.format {
			transition: none;
		}
		.feature:hover .feature-shot,
		.feature:active .feature-shot,
		.card:active {
			transform: none;
		}
	}
</style>
