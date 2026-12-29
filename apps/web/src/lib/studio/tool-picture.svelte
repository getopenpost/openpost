<!--
	What each Studio tool makes, drawn with one small product story: a picture
	with a headline, three shots on a timeline, one clip being cut, a screen
	recorded with the camera in its corner. Pointing at the tool lets the picture
	do its job once. Decorative; the link around it carries the name.
-->
<script lang="ts">
	import cup from '../../../../../assets/marketing/studio-cup-480.webp';
	import hands from '../../../../../assets/marketing/studio-hands-960.webp';
	import shelf from '../../../../../assets/marketing/studio-shelf.webp';
	import screenDark from '../../../../../assets/screenshots/calendar-detail-dark-768.webp';
	import screenLight from '../../../../../assets/screenshots/calendar-detail-light-768.webp';
	import { m } from '#lib/paraglide/messages.js';

	let { tool }: { tool: 'image' | 'video' | 'trim' | 'record' } = $props();
	/** Bar heights of the sound under the shots, in percent. */
	const sound = Array.from({ length: 40 }, (_, i) => 30 + ((i * 37) % 11) * 6);
</script>

<span class="picture" data-tool={tool} dir="ltr" aria-hidden="true">
	{#if tool === 'image'}
		<span class="page">
			<img src={cup} alt="" />
			<span class="headline" dir="auto">
				{m.studio_sample_headline()}
				<i></i><i></i><i></i><i></i>
			</span>
		</span>
	{:else if tool === 'video'}
		<span class="program">
			<img src={hands} alt="" />
			<img class="next" src={shelf} alt="" />
		</span>
		<span class="timeline">
			<span class="shots">
				<img src={hands} alt="" />
				<img src={shelf} alt="" />
				<img src={cup} alt="" />
			</span>
			<span class="sound">
				{#each sound as height, index (index)}<i style:height={`${height}%`}></i>{/each}
			</span>
			<span class="playhead"></span>
		</span>
	{:else if tool === 'trim'}
		<span class="clip">
			{#each { length: 5 }, index (index)}<img src={hands} alt="" />{/each}
			<span class="cut start"></span>
			<span class="cut end"></span>
		</span>
	{:else}
		<span class="screen">
			<img class="on-light" src={screenLight} alt="" />
			<img class="on-dark" src={screenDark} alt="" />
		</span>
		<span class="camera"><img src={hands} alt="" /></span>
		<span class="recording"></span>
	{/if}
</span>

<style>
	.picture {
		position: relative;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 5%;
		width: 100%;
		aspect-ratio: 4 / 3;
		overflow: hidden;
		border-radius: inherit;
		background: color-mix(in oklab, var(--foreground) 6%, var(--background));
		container-type: inline-size;
	}
	.picture img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.screen .on-dark,
	:global(.dark) .screen .on-light {
		display: none;
	}
	:global(.dark) .screen .on-dark {
		display: block;
	}
	.page,
	.program,
	.screen {
		position: relative;
		overflow: hidden;
		border-radius: 3px;
		box-shadow:
			0 1px 2px rgb(0 0 0 / 0.12),
			0 6px 18px rgb(0 0 0 / 0.1);
	}

	.page {
		height: 82%;
		aspect-ratio: 4 / 5;
	}
	.page img {
		object-position: 60% 50%;
	}
	.headline {
		position: absolute;
		inset-block-start: 7%;
		inset-inline: 7%;
		padding: 3px 4px;
		outline: 1.5px solid var(--primary);
		color: #1f2a22;
		font-size: 6.2cqi;
		font-weight: 700;
		line-height: 1.05;
		letter-spacing: -0.02em;
		text-align: start;
		transition: transform 260ms var(--ease-out, ease-out);
	}
	.headline i {
		position: absolute;
		width: 5px;
		height: 5px;
		border: 1px solid var(--primary);
		background: #fff;
	}
	.headline i:nth-of-type(odd) {
		left: -3px;
	}
	.headline i:nth-of-type(even) {
		right: -3px;
	}
	.headline i:nth-of-type(-n + 2) {
		top: -3px;
	}
	.headline i:nth-of-type(n + 3) {
		bottom: -3px;
	}

	.program {
		flex-shrink: 0;
		width: 70%;
		aspect-ratio: 16 / 9;
	}
	.program .next {
		position: absolute;
		inset: 0;
		opacity: 0;
		transition: opacity 160ms ease-out;
	}
	.timeline {
		position: relative;
		display: grid;
		gap: 3px;
		width: 84%;
	}
	.shots {
		display: grid;
		grid-template-columns: 5fr 4fr 3fr;
		grid-template-rows: minmax(0, 1fr);
		gap: 2px;
		height: 9cqi;
	}
	.shots img {
		min-width: 0;
		border-radius: 2px;
	}
	.sound {
		display: flex;
		align-items: center;
		justify-content: space-between;
		height: 5cqi;
	}
	.sound i {
		width: 2px;
		border-radius: 1px;
		background: color-mix(in oklab, var(--foreground) 28%, transparent);
	}
	.playhead {
		position: absolute;
		inset-block: -5px -3px;
		left: 0;
		width: 100%;
		transform: translateX(24%);
		transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.playhead::before {
		position: absolute;
		inset-block: 0;
		left: 0;
		width: 2px;
		border-radius: 1px;
		background: var(--primary);
		content: '';
	}

	.clip {
		position: relative;
		display: grid;
		grid-template-columns: repeat(5, 1fr);
		grid-template-rows: minmax(0, 1fr);
		width: 88%;
		height: 42%;
		overflow: hidden;
		border-radius: 4px;
	}
	.clip img {
		min-width: 0;
	}
	.cut {
		position: absolute;
		inset-block: 0;
		width: 60%;
		background: color-mix(in oklab, var(--muted) 78%, transparent);
		transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.cut.start {
		right: 100%;
		transform: translateX(26.7%);
		border-right: 5px solid var(--primary);
	}
	.cut.end {
		left: 100%;
		transform: translateX(-36.7%);
		border-left: 5px solid var(--primary);
	}

	.screen {
		width: 82%;
		aspect-ratio: 16 / 10;
	}
	.screen img {
		object-position: 0 0;
	}
	.camera {
		position: absolute;
		right: 12%;
		bottom: 12%;
		width: 24%;
		aspect-ratio: 1;
		overflow: hidden;
		border-radius: 50%;
		box-shadow:
			0 0 0 2px var(--background),
			0 4px 12px rgb(0 0 0 / 0.22);
		transition: transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
	}
	.camera img {
		object-position: 34% 60%;
	}
	.recording {
		position: absolute;
		top: 17%;
		right: 13%;
		width: 9px;
		height: 9px;
		border-radius: 50%;
		background: #e5352b;
		box-shadow: 0 0 0 3px color-mix(in oklab, #e5352b 22%, transparent);
	}

	@media (prefers-reduced-motion: reduce) {
		.headline,
		.program .next,
		.playhead,
		.cut,
		.camera {
			transition: none;
		}
	}

	@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
		:global(a:is(:hover, :focus-visible)) .headline {
			transform: translateY(6cqi);
		}
		:global(a:is(:hover, :focus-visible)) .playhead {
			transform: translateX(56%);
		}
		:global(a:is(:hover, :focus-visible)) .program .next {
			opacity: 1;
			transition-delay: 140ms;
		}
		:global(a:is(:hover, :focus-visible)) .cut.start {
			transform: translateX(46.7%);
		}
		:global(a:is(:hover, :focus-visible)) .cut.end {
			transform: translateX(-53.3%);
		}
		:global(a:is(:hover, :focus-visible)) .camera {
			transform: scale(1.12);
		}
	}
</style>
