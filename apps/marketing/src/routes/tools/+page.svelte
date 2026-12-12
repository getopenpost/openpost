<script lang="ts">
	import { ArrowRight, ShieldCheck } from '@lucide/svelte';
	import DirectoryControls from '../_components/DirectoryControls.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import ToolThumbnail from './ToolThumbnail.svelte';
	import { tools, getToolCategory } from '../_marketing';

	const categories = [
		'All tools',
		'Images',
		'Video',
		'Audio',
		'Previews',
		'Image converters',
		'Writing & planning',
		'Extensions'
	] as const;
	type Category = (typeof categories)[number];
	let category = $state<Category>('All tools');
	let query = $state('');
	const summaries = new Map([
		['background-remover', 'Erase the background and download a transparent PNG.'],
		['image-color-picker', 'Pick a color, copy its code, or extract a palette.'],
		['paste-image', 'Paste an image from your clipboard and download it as a file.'],
		['logo-maker', 'Choose an icon and colors. Download your logo as PNG or SVG.'],
		['quick-cut', 'Trim and join compatible video segments without re-encoding.'],
		['video-converter', 'Change video containers and codecs on your device.'],
		['mp4-to-mkv', 'Move compatible MP4 tracks into a Matroska container.'],
		['mkv-to-mp4', 'Save the primary MKV tracks in an MP4 container.'],
		['mp4-to-webm', 'Convert a clip to WebM for web playback.'],
		['webm-to-mp4', 'Save a WebM recording as MP4. Choose compatible codecs.'],
		['mov-to-mp4', 'Convert a supported camera or editing file to MP4.'],
		['video-codec-converter', 'Choose a video codec and bitrate supported by your device.'],
		['video-compressor', 'Reduce bitrate or resolution and compare the file size.'],
		['remove-audio-from-video', 'Remove the soundtrack and download a silent clip.'],
		['audio-converter', 'Change audio formats and choose output quality.'],
		['mp3-to-wav', 'Decode compressed audio to WAV for editing.'],
		['wav-to-mp3', 'Make a smaller MP3 copy of uncompressed audio.'],
		['m4a-to-mp3', 'Convert supported M4A audio to MP3.'],
		['mp3-to-m4a', 'Re-encode MP3 audio to AAC in an M4A file.'],
		['flac-to-mp3', 'Make a smaller MP3 delivery copy of lossless audio.'],
		['flac-to-wav', 'Decode FLAC audio to uncompressed WAV.'],
		['ogg-to-mp3', 'Convert Ogg audio for players that need MP3.'],
		['extract-audio-from-video', 'Save a video soundtrack as an audio file.'],
		['media-info', 'Check codecs, dimensions, duration and audio channels.']
	]);
	const featured = [
		'social-media-image-editor',
		'social-media-video-editor',
		'post-preview-generator'
	];
	const imageConversionSummary = 'Convert PNG, JPEG, and WebP images at their original size.';
	const directoryTools = tools
		.map((tool) => {
			const group = getToolCategory(tool.slug);
			return {
				...tool,
				category: group === 'Convert' ? 'Image converters' : group,
				summary: tool.slug === 'image-converter' ? imageConversionSummary : summaries.get(tool.slug)
			};
		})
		.sort((a, b) => Number(featured.includes(b.slug)) - Number(featured.includes(a.slug)));
	const filtered = $derived(
		directoryTools.filter(
			(tool) =>
				(category === 'All tools' || tool.category === category) &&
				`${tool.name} ${tool.slug.replaceAll('-', ' ')} ${tool.description} ${tool.summary ?? ''}`
					.toLowerCase()
					.includes(query.trim().toLowerCase())
		)
	);
</script>

<section class="tools-directory marketing-shell" aria-labelledby="tools-title">
	<PageHero align="start" titleId="tools-title">
		{#snippet title()}Free tools for <HeroAccent>social posts</HeroAccent>{/snippet}
		{#snippet lead()}
			<p>Preview a post, split a thread, or edit media without an account.</p>
			<p class="privacy">
				<ShieldCheck size={18} aria-hidden="true" /> Media tools run on your device. Downloads are free
				and have no watermark.
			</p>
		{/snippet}
	</PageHero>
	<DirectoryControls kind="tool" {categories} bind:category bind:query count={filtered.length} />
	{#each categories.slice(1) as group (group)}
		{@const entries = filtered.filter((tool) => tool.category === group)}
		{#if entries.length}
			<section
				class="tool-group"
				id={group === 'Extensions' ? 'extensions' : undefined}
				aria-label={group}
			>
				<h2>{group}</h2>
				{#if group === 'Image converters'}
					<p class="group-description">{imageConversionSummary}</p>
				{/if}
				<div
					class="tool-grid"
					class:extension-grid={group === 'Extensions'}
					class:illustrated={[
						'Images',
						'Video',
						'Audio',
						'Image converters',
						'Extensions'
					].includes(group)}
				>
					{#each entries as tool (tool.slug)}
						<a class="tool-card focus-ring" href={`/tools/${tool.slug}`}>
							<div class="tool-visual"><ToolThumbnail slug={tool.slug} /></div>
							<div class="tool-copy">
								<h3>{tool.name}</h3>
								{#if group !== 'Image converters'}
									<p>{tool.summary ?? tool.description}</p>
								{/if}
							</div>
							<ArrowRight class="tool-arrow" size={18} aria-hidden="true" />
						</a>
					{/each}
				</div>
			</section>
		{/if}
	{/each}
</section>

<style>
	.tools-directory {
		padding-bottom: 80px;
	}
	.privacy {
		display: flex;
		align-items: start;
		gap: 8px;
		margin-top: 20px;
		color: var(--muted-foreground);
		font-size: 14px;
		line-height: 1.6;
	}
	.privacy :global(svg) {
		flex-shrink: 0;
		margin-top: 2px;
	}
	.tool-group {
		margin-top: 40px;
	}
	.group-description {
		margin-top: 8px;
		color: var(--muted-foreground);
	}
	.tool-group > h2 {
		font-size: 23px;
		letter-spacing: -0.02em;
		font-weight: 600;
	}
	.tool-grid {
		margin-top: 20px;
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
		gap: 16px;
	}
	.tool-card {
		display: grid;
		grid-template-columns: 88px minmax(0, 1fr);
		align-content: start;
		align-items: start;
		gap: 16px;
		position: relative;
		padding: 20px;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--background);
	}
	.tool-card:hover {
		background: var(--marketing-section);
		border-color: var(--muted-foreground);
	}
	.tool-visual {
		height: 72px;
		overflow: hidden;
		border-radius: 8px;
	}
	.tool-copy {
		min-width: 0;
	}
	.tool-card h3 {
		font-size: 17px;
		font-weight: 600;
		line-height: 1.35;
		text-wrap: pretty;
	}
	.tool-card p {
		margin-top: 6px;
		font-size: 14px;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.tool-card :global(.tool-arrow) {
		display: none;
	}
	.illustrated .tool-card {
		display: flex;
		flex-direction: column;
		padding: 0;
		gap: 0;
	}
	.illustrated .tool-visual {
		width: 100%;
		height: 176px;
		border-radius: 11px 11px 0 0;
	}
	.illustrated .tool-copy {
		padding: 20px 44px 20px 20px;
	}
	.illustrated :global(.tool-arrow) {
		display: block;
		position: absolute;
		right: 20px;
		top: 198px;
	}
	@media (min-width: 1000px) {
		.tool-grid {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	@media (max-width: 599px) {
		.tool-grid {
			grid-template-columns: 1fr;
			gap: 12px;
		}
		.tool-card,
		.illustrated .tool-card {
			display: grid;
			grid-template-columns: 64px minmax(0, 1fr);
			padding: 16px;
			gap: 12px;
		}
		.tool-visual,
		.illustrated .tool-visual {
			height: 64px;
			width: 64px;
			border-radius: 6px;
		}
		.illustrated .tool-copy {
			padding: 0;
		}
		.illustrated :global(.tool-arrow) {
			display: none;
		}
		.tool-card h3 {
			font-size: 16px;
		}
	}
	.extension-grid {
		grid-template-columns: repeat(2, minmax(0, 1fr));
	}
	.extension-grid :global(.tool-arrow) {
		top: 302px;
	}
	.extension-grid .tool-visual {
		height: 280px;
	}
	@media (max-width: 599px) {
		.extension-grid {
			grid-template-columns: 1fr;
		}
		.extension-grid .tool-card {
			display: flex;
			padding: 0;
			gap: 0;
		}
		.extension-grid .tool-visual {
			width: 100%;
			height: 200px;
			border-radius: 11px 11px 0 0;
		}
		.extension-grid .tool-copy {
			padding: 20px;
		}
	}
</style>
