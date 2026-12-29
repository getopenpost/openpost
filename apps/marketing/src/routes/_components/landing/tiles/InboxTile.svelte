<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import { cubicOut } from 'svelte/easing';
	import { fade, fly } from 'svelte/transition';
	import { live } from '../../motion/live';
	import PostizSocialLogo from '../../PostizSocialLogo.svelte';
	import { firstGrapheme } from '../initial';

	/** Comments wait in one list. The top one gets its reply, leaves, and the next one moves up. */
	const comments = [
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
			reply: 'Yes, top rack is fine.'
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
			text: 'Could you make forty for a café?',
			reply: 'Happy to. Sending dates now.'
		},
		{
			name: 'Tomás',
			platform: 'bluesky',
			text: 'That glaze is unreal.',
			reply: 'Thank you! Twelve tries.'
		}
	] as const;
	const tints = ['#e9c3ab', '#b9c9bd', '#c0cad8', '#e3d3a8', '#d5bfd3'];
	type Item = { key: number; index: number };
	let queue = $state<Item[]>([0, 1, 2, 3].map((index) => ({ key: index, index })));
	let next = 4;
	const first = $derived(comments[queue[0]?.index ?? 0]);
	let typed = $state<number>(comments[0].reply.length);
	let sent = $state(true);
	let timer: ReturnType<typeof setTimeout> | undefined;

	function wait(run: () => void, delay: number) {
		clearTimeout(timer);
		timer = setTimeout(run, delay);
	}
	function type() {
		if (typed < first.reply.length) {
			typed += 1;
			wait(type, 34);
			return;
		}
		wait(() => {
			sent = true;
			wait(advance, 1300);
		}, 380);
	}
	function advance() {
		queue = [...queue.slice(1), { key: next, index: next % comments.length }];
		next += 1;
		typed = 0;
		sent = false;
		wait(type, 900);
	}
	/** Bring a waiting comment to the front. */
	function pick(item: Item) {
		if (item.key === queue[0]?.key) return;
		queue = [item, ...queue.filter((other) => other.key !== item.key)];
		typed = 0;
		sent = false;
		wait(type, 500);
	}
	/** Rows only move up. They change height too, and scaling them to match squashes the words. */
	function climb(_row: Element, { from, to }: { from: DOMRect; to: DOMRect }) {
		const distance = from.top - to.top;
		return {
			duration: 460,
			easing: cubicOut,
			css: (_t: number, u: number) => `transform: translateY(${u * distance}px)`
		};
	}
	function play(visible: boolean) {
		clearTimeout(timer);
		if (visible) wait(sent ? advance : type, 900);
	}
	$effect(() => () => clearTimeout(timer));
</script>

<div class="inbox" aria-hidden="true" use:live={play}>
	{#each queue as item, position (item.key)}
		{@const comment = comments[item.index]}
		<div
			class="row"
			class:front={position === 0}
			role="presentation"
			animate:climb
			in:fade={{ duration: 260, delay: 160 }}
			out:fly={{ x: 90, duration: 300 }}
			onclick={() => pick(item)}
		>
			<span class="face" style:background={tints[item.index]}>
				{firstGrapheme(comment.name)}<PostizSocialLogo platform={comment.platform} />
			</span>
			<div class="said">
				<strong>{comment.name}</strong>
				<p>{comment.text}</p>
				{#if position === 0}
					<p class="reply" class:sent>
						<span>{comment.reply.slice(0, typed)}</span><span class="rest"
							>{comment.reply.slice(typed)}</span
						>
						<Check size={14} strokeWidth={3} />
					</p>
				{/if}
			</div>
		</div>
	{/each}
</div>

<style>
	.inbox {
		position: relative;
		display: grid;
		align-content: start;
		height: 100%;
		overflow: clip;
	}
	.row {
		display: grid;
		grid-template-columns: 2.5rem minmax(0, 1fr);
		gap: 0.75rem;
		padding: 0.875rem 1rem;
		border-bottom: 1px solid color-mix(in oklab, var(--foreground) 8%, transparent);
		background: var(--card);
		cursor: pointer;
	}
	.front {
		cursor: default;
	}
	.face {
		position: relative;
		display: grid;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: 50%;
		color: #2a1f18;
		font-weight: 600;
	}
	.face :global(img) {
		position: absolute;
		inset: auto -0.25rem -0.25rem auto;
		width: 1.125rem;
		height: 1.125rem;
		border-radius: 0.3125rem;
		box-shadow: 0 0 0 2px var(--card);
	}
	strong {
		font-size: 0.875rem;
		font-weight: 600;
	}
	.said p {
		overflow: hidden;
		font-size: 0.9375rem;
		line-height: 1.4;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.reply {
		display: flex;
		align-items: center;
		width: fit-content;
		max-width: 100%;
		margin-top: 0.625rem;
		padding: 0.5rem 0.75rem;
		border-radius: 0.875rem 0.875rem 0.875rem 0.25rem;
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
		transition:
			background-color 220ms ease-out,
			color 220ms ease-out;
	}
	.reply.sent {
		background: var(--primary);
		color: var(--primary-foreground);
	}
	.reply :global(svg) {
		flex: none;
		width: 0;
		opacity: 0;
		transition:
			width 220ms var(--marketing-ease-out),
			margin 220ms var(--marketing-ease-out),
			opacity 220ms ease-out;
	}
	.reply.sent :global(svg) {
		width: 0.875rem;
		margin-inline-start: 0.5rem;
		opacity: 1;
	}
	.rest {
		visibility: hidden;
	}
</style>
