<script lang="ts">
	import { Slider } from '@openpost/ui/components/slider';
	import Pause from '@lucide/svelte/icons/pause';
	import Play from '@lucide/svelte/icons/play';
	import { onDestroy } from 'svelte';
	import { observeVisibility } from '../../motion/live';

	/**
	 * The Video Editor with a sample cut on it. Everything on screen follows from `time`, so the
	 * playhead can be dragged both ways.
	 */
	const LENGTH = 9;
	/** The slider moves in steps. Playback does not, so it never reads its time back from there. */
	const STEP = 0.05;
	/** Seconds each transition takes. It ends at the start of its clip plus this. */
	const BLEND = 0.7;
	const clips = [
		{ from: 0, to: 3.2, art: 'studio-hands-960', name: 'hands.mp4', pan: [-3, 2], grow: 0.1 },
		{ from: 3.2, to: 6, art: 'studio-cup', name: 'coffee.mp4', pan: [3, -2], grow: 0.14 },
		{ from: 6, to: LENGTH, art: 'studio-shelf', name: 'shelf.mp4', pan: [-4, 0], grow: 0.08 }
	] as const;
	const captions = [
		{ from: 0.3, to: 1.7, words: ['Twelve', 'new', 'cups'] },
		{ from: 1.7, to: 3.4, words: ['came', 'out', 'today'] },
		{ from: 3.4, to: 5.9, words: ['no', 'two', 'the', 'same'] },
		{ from: 6.2, to: 8.7, words: ['in', 'the', 'shop', 'Friday'] }
	];
	/** Speech, as a share of full volume. Fixed, so the server and the browser draw the same wave. */
	const wave = Array.from({ length: 96 }, (_, index) => {
		const at = (index / 96) * LENGTH;
		const speaking = captions.some((line) => at >= line.from && at <= line.to - 0.25);
		const grain = Math.abs(Math.sin(index * 12.9898) * 43758.5453) % 1;
		return speaking ? 0.35 + grain * 0.65 : 0.08 + grain * 0.12;
	});

	let time = $state(1.35);
	let playing = $state(true);
	let onScreen = $state(false);
	/** With reduced motion nothing starts by itself, and the Play button still plays. */
	let calm = false;
	let resume: ReturnType<typeof setTimeout> | undefined;
	const share = (seconds: number) => (seconds / LENGTH) * 100;
	const ease = (t: number) => t * t * (3 - 2 * t);

	const line = $derived(captions.find((item) => time >= item.from && time < item.to));
	const spoken = $derived(
		line ? Math.floor(((time - line.from) / (line.to - line.from)) * line.words.length) : -1
	);

	/** Each clip drifts while it plays. The second opens as a circle and the third slides over. */
	function look(index: number) {
		const clip = clips[index] ?? clips[0];
		const along = Math.min(1, Math.max(0, (time - clip.from) / (clip.to - clip.from)));
		const zoom = 1.06 + clip.grow * along;
		const [x, y] = clip.pan;
		const open = index ? ease(Math.min(1, Math.max(0, (time - clip.from) / BLEND))) : 1;
		const clipPath =
			index === 1
				? `circle(${(open * 72).toFixed(2)}% at 50% 50%)`
				: index === 2
					? `inset(0 0 0 ${((1 - open) * 100).toFixed(2)}%)`
					: 'none';
		return `clip-path:${clipPath};--shift:${(x * along).toFixed(3)}% ${(y * along).toFixed(3)}%;--zoom:${zoom.toFixed(4)};visibility:${open > 0 ? 'visible' : 'hidden'}`;
	}
	const stamp = $derived(
		`0:0${Math.floor(time)}.${String(Math.floor((time % 1) * 10)).padStart(1, '0')}`
	);

	$effect(() => {
		if (!playing || !onScreen) return;
		let before = performance.now();
		let frame = requestAnimationFrame(function tick(now) {
			time = (time + Math.min(0.1, (now - before) / 1000)) % LENGTH;
			before = now;
			frame = requestAnimationFrame(tick);
		});
		return () => cancelAnimationFrame(frame);
	});
	function visibility(visible: boolean, reduced: boolean) {
		onScreen = visible;
		if (reduced && !calm) {
			clearTimeout(resume);
			resume = undefined;
			playing = false;
		}
		calm = reduced;
	}
	onDestroy(() => clearTimeout(resume));

	/** Dragging takes over. The cut plays on a moment after the hand leaves. */
	function scrub() {
		const wasPlaying = playing || resume !== undefined;
		playing = false;
		clearTimeout(resume);
		if (wasPlaying)
			resume = setTimeout(() => {
				resume = undefined;
				playing = true;
			}, 1600);
	}
	function toggle() {
		clearTimeout(resume);
		resume = undefined;
		playing = !playing;
	}
</script>

<div class="editor" dir="ltr" use:observeVisibility={visibility}>
	<div class="preview">
		{#each clips as clip, index (clip.name)}
			<div class="shot" style={look(index)}>
				<img src="/assets/marketing/{clip.art}.webp" alt="" loading="lazy" />
			</div>
		{/each}
		<p class="caption" aria-hidden="true">
			{#if line}
				{#each line.words as word, index (word)}
					<span class:said={index === spoken}>{word}</span>{' '}
				{/each}
			{/if}
		</p>
	</div>
	<div class="timeline">
		<div class="bar">
			<button type="button" onclick={toggle} aria-label={playing ? 'Pause sample' : 'Play sample'}>
				{#if playing}
					<Pause size={18} fill="currentColor" aria-hidden="true" />
				{:else}
					<Play size={18} fill="currentColor" aria-hidden="true" />
				{/if}
			</button>
			<span class="stamp">{stamp}</span>
			<span class="total">/ 0:09.0</span>
		</div>
		<div class="tracks" style:--at="{share(time)}%">
			<div class="track words" aria-hidden="true">
				{#each captions as item (item.from)}
					<span
						class:now={item === line}
						style:left="{share(item.from)}%"
						style:width="{share(item.to - item.from)}%"
					>
						{item.words.join(' ')}
					</span>
				{/each}
			</div>
			<div class="track film" aria-hidden="true">
				{#each clips as clip (clip.name)}
					<span
						style:left="{share(clip.from)}%"
						style:width="{share(clip.to - clip.from)}%"
						style:background-image="url('/assets/marketing/{clip.art}.webp')"
					>
						<b>{clip.name}</b>
					</span>
				{/each}
			</div>
			<div class="track sound" aria-hidden="true">
				{#each wave as loud, index (index)}
					<i
						class:past={(index / wave.length) * LENGTH < time}
						style:height="{(loud * 100).toFixed(1)}%"
					></i>
				{/each}
			</div>
			<span class="playhead" aria-hidden="true"></span>
			<Slider
				bind:value={
					() => Number((Math.round(time / STEP) * STEP).toFixed(2)), (next) => (time = next)
				}
				max={LENGTH - 0.01}
				step={STEP}
				dir="ltr"
				class="scrubber"
				ariaLabel="Scrub the sample video"
				ariaValueText="{time.toFixed(1)} seconds"
				onValueChange={scrub}
			/>
		</div>
	</div>
</div>

<style>
	.editor {
		display: flex;
		flex-direction: column;
		height: 100%;
		background: #17120f;
		color: #f5eee6;
	}
	.preview {
		position: relative;
		flex: 1;
		min-height: 0;
		overflow: clip;
		container-type: size;
	}
	.shot {
		position: absolute;
		inset: 0;
	}
	.shot img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		translate: var(--shift);
		scale: var(--zoom);
	}
	.caption {
		position: absolute;
		inset: auto 1rem 9%;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0 0.28em;
		font-size: clamp(1.375rem, 7cqw, 3rem);
		font-weight: 750;
		line-height: 1.1;
		letter-spacing: -0.03em;
		color: #fff;
		text-shadow:
			0 0.05em 0.1em rgb(0 0 0 / 45%),
			0 0.1em 0.6em rgb(0 0 0 / 55%);
	}
	.caption span.said {
		color: #ffb27a;
	}
	.timeline {
		flex: none;
		padding: 0.375rem 0.875rem 0.875rem;
	}
	.bar {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
	}
	.total {
		color: #a59a90;
	}
	button {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		margin-inline-start: -0.5rem;
		border-radius: 0.5rem;
		cursor: pointer;
	}
	@media (pointer: coarse) {
		button {
			width: 2.75rem;
			height: 2.75rem;
		}
	}
	button:hover {
		background: #3a3029;
	}
	button:focus-visible {
		outline: 2px solid #f0a683;
		outline-offset: -2px;
	}
	.tracks {
		position: relative;
		display: grid;
		gap: 0.25rem;
	}
	.track {
		position: relative;
		overflow: clip;
		border-radius: 0.375rem;
	}
	.track span {
		position: absolute;
		inset-block: 0;
		overflow: hidden;
		border: 1px solid #17120f;
		border-radius: 0.375rem;
		white-space: nowrap;
	}
	.words {
		height: 1.5rem;
	}
	.words span {
		padding-inline: 0.5rem;
		background: #4b3a63;
		font-size: 0.75rem;
		line-height: 1.375rem;
		text-overflow: ellipsis;
		color: #e9defa;
		transition: background-color 160ms ease-out;
	}
	.words span.now {
		background: #7557a3;
		color: #fff;
	}
	.film {
		height: 3rem;
	}
	.film span {
		background-size: auto 100%;
		background-repeat: repeat-x;
	}
	.film b {
		position: absolute;
		inset: auto auto 0.1875rem 0.1875rem;
		padding: 0 0.3125rem;
		border-radius: 0.25rem;
		background: rgb(23 18 15 / 72%);
		font-size: 0.6875rem;
		font-weight: 500;
		line-height: 1.5;
	}
	.sound {
		display: flex;
		align-items: center;
		gap: 1px;
		height: 2rem;
		padding-inline: 1px;
		background: #203a30;
	}
	.sound i {
		flex: 1;
		min-width: 0;
		border-radius: 1px;
		background: #5d9a80;
	}
	.sound i.past {
		background: #a5dfc4;
	}
	.playhead {
		position: absolute;
		inset: -0.5rem auto -0.25rem var(--at);
		width: 2px;
		margin-inline-start: -1px;
		border-radius: 1px;
		background: #ff8f52;
		pointer-events: none;
	}
	.playhead::before {
		position: absolute;
		top: -0.25rem;
		left: 50%;
		width: 0.75rem;
		height: 0.625rem;
		border-radius: 0.1875rem 0.1875rem 0.375rem 0.375rem;
		background: inherit;
		translate: -50%;
		content: '';
	}
	/* The whole timeline is the track; the playhead above is what it looks like. */
	.tracks :global(.scrubber) {
		position: absolute;
		inset: -0.5rem 0 -0.25rem;
		height: auto;
		opacity: 0;
		cursor: ew-resize;
		touch-action: pan-y;
	}
	.tracks:has(:global([role='slider']:focus-visible)) {
		outline: 2px solid #f0a683;
		outline-offset: 4px;
		border-radius: 0.375rem;
	}
</style>
