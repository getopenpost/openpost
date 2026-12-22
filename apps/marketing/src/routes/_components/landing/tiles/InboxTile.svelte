<script lang="ts">
	import { createFrameLoop } from '@openpost/dither/engine';
	import { DitherShader } from '@openpost/ui/components/dither';
	import { onMount } from 'svelte';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';
	import { RIPPLES } from '../scenes';
	import Tile from './Tile.svelte';

	const messages = [
		{
			name: 'Clara',
			platform: 'instagram',
			text: 'Is the dark green one still free?',
			reply: 'It is. Yours until Friday.'
		},
		{
			name: 'Rui',
			platform: 'facebook',
			text: 'Are these dishwasher safe?',
			reply: 'Yes, top rack.'
		},
		{
			name: 'Beatriz',
			platform: 'threads',
			text: 'Do you teach a wheel class?',
			reply: 'Every Saturday. Two seats left.'
		},
		{
			name: 'Helena',
			platform: 'linkedin',
			text: 'Could you make forty for a restaurant?',
			reply: 'Happy to. Sending dates now.'
		}
	] as const;

	let head = $state(0);
	let answered = $state(true);
	let timer: ReturnType<typeof setInterval> | undefined;
	function onlive(live: boolean) {
		clearInterval(timer);
		if (!live) return;
		timer = setInterval(() => {
			if (answered) {
				answered = false;
				head += 1;
			} else {
				answered = true;
				age = 0;
			}
		}, 1500);
	}
	// The shader reads this object on every frame.
	const uniforms: { pulse: [number, number, number] } = { pulse: [0.8, 0.86, 9] };
	let age = 9;
	let pond: HTMLElement;
	onMount(() => {
		const loop = createFrameLoop(
			(_, delta) => {
				age += delta;
				uniforms.pulse[2] = age;
			},
			{ target: pond, fps: 60 }
		);
		return () => loop.destroy();
	});
	// Three cards deep: the one being answered and two behind it.
	const stack = $derived(
		[2, 1, 0].map((depth) => ({
			key: head + depth,
			depth,
			...messages[(head + depth) % messages.length]
		}))
	);
</script>

<Tile
	id="tile-inbox"
	title="Answer everyone."
	text="Comments and messages from supported accounts, in one inbox."
	href="https://openpo.st/docs/guides/inbox"
	link="See inbox support"
	tone="blue"
	{onlive}
>
	{#snippet scene()}
		<div class="pond" bind:this={pond}>
			<DitherShader
				class="size-full"
				field={RIPPLES}
				{uniforms}
				palette={['transparent', '#2f6fc4', '#8cc4ff']}
				matrix="bayer8"
				cell={2}
				fps={40}
				stillTime={4}
			/>
		</div>
	{/snippet}
	<div class="stack" aria-hidden="true">
		{#each stack as item (item.key)}
			<div class="card" style:--depth={item.depth}>
				<div class="line">
					<PostizSocialLogo platform={item.platform} />
					<div><strong>{item.name}</strong><span>{item.text}</span></div>
				</div>
				<div class="reply" class:on={item.depth === 0 && answered}>{item.reply}</div>
			</div>
		{/each}
	</div>
</Tile>

<style>
	.pond {
		position: absolute;
		inset: 0;
	}
	.stack {
		position: absolute;
		inset: auto clamp(1.25rem, 2.4vw, 2rem) 2rem;
		height: 12rem;
	}
	.card {
		position: absolute;
		inset: auto 0 0;
		display: grid;
		gap: 0.75rem;
		height: 9.5rem;
		align-content: start;
		padding: 1rem;
		border-radius: 1rem;
		background: #fffaf0;
		color: #16201b;
		box-shadow: 0 0.75rem 1.75rem -1rem #04183399;
		transform: translateY(calc(var(--depth) * -1.35rem)) scale(calc(1 - var(--depth) * 0.06));
		filter: brightness(calc(1 - var(--depth) * 0.09));
		transition:
			transform 520ms var(--marketing-ease-out),
			filter 520ms var(--marketing-ease-out);
		animation: arrive 420ms var(--marketing-ease-out);
	}
	@keyframes arrive {
		from {
			opacity: 0;
			transform: translateY(-5rem) scale(0.84);
		}
	}
	.line {
		display: flex;
		gap: 0.75rem;
		align-items: center;
		font-size: 1rem;
		line-height: 1.35;
	}
	.line :global(img) {
		width: 2.25rem;
		height: 2.25rem;
		flex: none;
		border-radius: 24%;
	}
	strong {
		display: block;
		font-size: 0.875rem;
		font-weight: 600;
	}
	.reply {
		justify-self: end;
		padding: 0.5rem 0.875rem;
		border-radius: 1rem 1rem 0.25rem;
		background: #17529c;
		color: #fff;
		font-size: 0.9375rem;
		opacity: 0;
		transform: translateY(0.5rem) scale(0.94);
		transform-origin: 100% 100%;
	}
	.reply.on {
		opacity: 1;
		transform: none;
		transition:
			opacity 180ms ease-out,
			transform 280ms cubic-bezier(0.34, 1.4, 0.64, 1);
	}
	@media (prefers-reduced-motion: reduce) {
		.card {
			animation: none;
			transition: none;
		}
	}
</style>
