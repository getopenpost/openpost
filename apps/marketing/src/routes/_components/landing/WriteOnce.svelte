<script lang="ts">
	import { onMount } from 'svelte';
	import { fly } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import { SocialPreview, createPreviewModel } from '@openpost/social-preview';
	import { Textarea } from '@openpost/ui/components/textarea';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import DraftNextAction from '../tools/DraftNextAction.svelte';
	import {
		fitToChannel,
		summarizeFit,
		writeOnceChannels,
		writeOnceSample,
		type WriteOnceKey
	} from './write-once';

	let text = $state(writeOnceSample);
	let selected = $state<WriteOnceKey[]>(['x', 'linkedin', 'bluesky']);
	// Controls do nothing until the page hydrates, so they stay read-only until then.
	let ready = $state(false);
	onMount(() => {
		ready = true;
	});

	const number = new Intl.NumberFormat('en-US');
	const cards = $derived(
		writeOnceChannels
			.filter((channel) => selected.includes(channel.key))
			.map((channel) => {
				const fit = fitToChannel(text, channel);
				return {
					channel,
					fit,
					summary: summarizeFit(fit, number.format),
					model: createPreviewModel({
						platform: channel.key,
						format: fit.parts.length > 1 ? 'thread' : 'post',
						identity: { displayName: 'Your studio', handle: 'yourstudio' },
						segments: fit.parts.map((part, index) => ({ id: `part-${index}`, text: part }))
					})
				};
			})
	);

	function toggle(key: WriteOnceKey) {
		if (selected.includes(key)) {
			if (selected.length > 1) selected = selected.filter((item) => item !== key);
		} else {
			selected = writeOnceChannels
				.map((channel) => channel.key)
				.filter((item) => item === key || selected.includes(item));
		}
	}

	const pop = () => ({ y: prefersReducedMotion.current ? 0 : 4, duration: 160 });
</script>

<div class="write-once">
	<div class="composer">
		<label for="write-once-text" class="composer-label">Write it once</label>
		<Textarea
			id="write-once-text"
			unstyled
			class="focus-ring"
			bind:value={text}
			readonly={!ready}
			rows={8}
			spellcheck="false"
			maxlength={3000}
		/>
	</div>

	<div class="previews-wrap">
		<div class="previews-head">
			<p class="caption">The same previews you get in the app.</p>
			<div class="channels" role="group" aria-label="Preview channels">
				{#each writeOnceChannels as channel (channel.key)}
					{@const on = selected.includes(channel.key)}
					<button
						type="button"
						class="channel focus-ring"
						aria-pressed={on}
						disabled={!ready}
						onclick={() => toggle(channel.key)}
						><PostizSocialLogo
							platform={channel.key}
							class={channel.key === 'x' || channel.key === 'threads' ? 'mark-mono' : undefined}
						/>{channel.name}</button
					>
				{/each}
			</div>
		</div>
		<!-- The row scrolls sideways when the cards do not fit, so it takes focus for keyboard scrolling. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<ul class="previews focus-ring" aria-label="Previews" tabindex="0">
			{#each cards as { channel, summary, model } (channel.key)}
				<li class="card" data-channel={channel.key}>
					<div class="meta">
						<strong>{channel.name}</strong>
						<span class="count" class:over={summary.tone === 'over'}>{summary.count}</span>
						{#key summary.tone === 'over' ? 'over' : summary.status}
							<span class="status" class:warn={summary.tone === 'over'} in:fly={pop()}
								>{summary.status}</span
							>
						{/key}
					</div>
					<div class="preview">
						<SocialPreview {model} compact />
					</div>
				</li>
			{/each}
		</ul>
	</div>

	<div class="continue">
		<DraftNextAction
			label="Continue in OpenPost"
			disabled={!ready || !text.trim()}
			draft={{ version: 1, parts: [text], files: [], link: '' }}
		/>
	</div>
</div>

<style>
	.write-once {
		display: grid;
		grid-template-columns: minmax(0, 20rem) minmax(0, 1fr);
		grid-template-rows: 1fr auto;
		grid-template-areas:
			'composer previews'
			'continue previews';
		gap: 16px 20px;
		padding: 20px;
		border: 1px solid var(--border);
		border-radius: 28px;
		background-color: var(--marketing-section);
		box-shadow: 0 1.5rem 5rem color-mix(in oklch, var(--foreground) 7%, transparent);
	}

	.composer {
		grid-area: composer;
		display: flex;
		flex-direction: column;
		gap: 14px;
		padding: 20px;
		border-radius: 18px;
		background: var(--card);
		color: var(--card-foreground);
		border: 1px solid var(--border);
	}
	.composer-label {
		font-size: 14px;
		font-weight: 600;
	}
	.composer :global(textarea) {
		flex: 1;
		width: 100%;
		min-height: 14rem;
		resize: none;
		padding: 12px 14px;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--background);
		color: var(--foreground);
		font: inherit;
		font-size: 16px;
		line-height: 1.55;
	}
	.channels {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.channel {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 12px 0 8px;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: transparent;
		color: var(--muted-foreground);
		font-size: 14px;
		font-weight: 550;
		transition:
			transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out),
			background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.channel :global(img) {
		width: 18px;
		height: 18px;
		opacity: 0.45;
	}
	.channel[aria-pressed='true'] {
		border-color: var(--foreground);
		background: var(--foreground);
		color: var(--background);
	}
	.channel[aria-pressed='true'] :global(img) {
		opacity: 1;
	}
	/* X and Threads marks are black tiles; on the dark canvas an off chip shows them inverted. */
	:global(.dark) .channel[aria-pressed='false'] :global(img.mark-mono) {
		filter: invert(1);
	}
	.channel:disabled {
		cursor: default;
	}
	.channel:active:not(:disabled) {
		transform: scale(0.97);
	}
	@media (pointer: coarse) {
		.channel {
			min-height: 44px;
		}
	}
	/* The shared action brings its own rule and spacing; the composer already separates it. */
	.continue {
		grid-area: continue;
		padding-inline: 4px;
	}
	.continue :global(> div) {
		margin-top: 0;
		padding-top: 0;
		border-top: 0;
	}

	.previews-wrap {
		grid-area: previews;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 12px;
	}
	.previews-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 16px;
	}
	.caption {
		font-size: 14px;
		font-weight: 550;
		color: var(--muted-foreground);
	}
	.previews {
		display: grid;
		grid-auto-flow: column;
		grid-auto-columns: minmax(17rem, 1fr);
		gap: 16px;
		overflow-x: auto;
		scroll-snap-type: x mandatory;
		scrollbar-width: thin;
		padding-bottom: 4px;
	}
	.card {
		display: flex;
		flex-direction: column;
		min-width: 0;
		scroll-snap-align: start;
		border-radius: 16px;
		background: var(--card);
		color: var(--card-foreground);
		border: 1px solid var(--border);
		overflow: hidden;
	}
	.meta {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 10px 14px;
		white-space: nowrap;
		border-bottom: 1px solid var(--border);
		font-size: 13px;
	}
	.meta strong {
		font-weight: 600;
		margin-right: auto;
	}
	.count {
		font-variant-numeric: tabular-nums;
		color: var(--muted-foreground);
	}
	.count.over {
		color: var(--foreground);
		font-weight: 600;
	}
	.status {
		display: inline-block;
		padding: 2px 8px;
		border-radius: 999px;
		background: var(--muted);
		font-weight: 550;
	}
	.status.warn {
		background: color-mix(in oklch, var(--destructive) 14%, transparent);
		color: var(--destructive);
	}
	/* A fixed window keeps the panel still while the text grows; a fade marks the clip. */
	.preview {
		position: relative;
		height: 26rem;
		overflow: hidden;
	}
	/* LinkedIn fits the whole post, so it is shown expanded like its threaded neighbours. */
	.card[data-channel='linkedin'] .preview :global(.preview-text p) {
		-webkit-line-clamp: unset !important;
		line-clamp: unset !important;
	}
	.card[data-channel='linkedin'] .preview :global(.preview-text > button) {
		display: none;
	}
	.preview::after {
		content: '';
		position: absolute;
		inset: auto 0 0;
		height: 64px;
		background: linear-gradient(transparent, var(--card));
		pointer-events: none;
	}

	@media (max-width: 900px) {
		.write-once {
			grid-template-columns: minmax(0, 1fr);
			grid-template-rows: auto;
			grid-template-areas: 'composer' 'previews' 'continue';
			padding: 12px;
			gap: 16px;
			border-radius: 22px;
		}
		.composer {
			padding: 16px;
		}
		.composer :global(textarea) {
			flex: none;
			height: 11rem;
			min-height: 0;
		}
		.caption {
			padding-inline: 4px;
		}
		.channels {
			gap: 6px;
		}
		.channel {
			padding-inline: 12px;
		}
		.continue {
			padding: 0 4px 4px;
		}
		.previews {
			grid-auto-columns: min(19rem, 86%);
		}
		.preview {
			height: 22rem;
		}
	}

	@media (max-width: 420px) {
		.channel :global(img) {
			display: none;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.channel {
			transition: none;
		}
		.channel:active:not(:disabled) {
			transform: none;
		}
	}
</style>
