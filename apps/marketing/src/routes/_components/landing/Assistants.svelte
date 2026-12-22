<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Check from '@lucide/svelte/icons/check';
	import { live } from '../motion/live';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import Thinking from './Thinking.svelte';

	/**
	 * A sample chat with an assistant that is connected to OpenPost. Every step is something the
	 * MCP tools do: read the week, read a post's numbers, save a draft, check it and schedule it.
	 * The chats take turns until someone picks one.
	 */
	const assistants = ['ChatGPT', 'Claude'] as const;
	const chats = [
		{
			ask: 'We’re opening the shop Friday at 10. Tell everyone.',
			steps: ['Wrote a post for each network', 'Checked the limits', 'Scheduled it'],
			reply: 'All set for Friday. X gets the short one, LinkedIn gets the story behind the glaze.',
			posts: [
				{
					networks: ['x', 'instagram', 'linkedin', 'threads', 'tiktok'],
					text: 'Kiln’s open. Twelve new cups, no two the same green.',
					when: 'Fri 10:00'
				}
			]
		},
		{
			ask: 'What are potters talking about today? Write my take on it.',
			steps: ['Searched the web', 'Read how you usually write', 'Saved a draft'],
			reply: 'Mostly mugs designed by AI. You make mugs, so I kept it short.',
			posts: [
				{
					networks: ['x', 'threads'],
					text: 'An AI designed a mug this week. Mine has a thumbprint in it.',
					when: 'Draft'
				}
			]
		},
		{
			ask: 'Which post did best last month? Do another one like it.',
			steps: ['Read last month’s numbers', 'Saved a draft'],
			reply: 'The kiln opening, by a long way. Here’s the next one.',
			posts: [
				{
					networks: ['instagram', 'threads'],
					text: 'The kiln is full again. Guess how many greens this time.',
					when: 'Draft'
				}
			]
		},
		{
			ask: 'What’s empty next week? Fill it from my notes.',
			steps: ['Read next week', 'Read your notes', 'Saved two drafts'],
			reply: 'Tuesday and Thursday were empty. Have a look before they go out.',
			posts: [
				{ networks: ['linkedin'], text: 'What a failed glaze costs, in euros.', when: 'Tue 9:00' },
				{ networks: ['x', 'bluesky'], text: 'Studio rules, written by the cat.', when: 'Thu 9:00' }
			]
		}
	] as const;

	let picked = $state(0);
	let assistant = $state<(typeof assistants)[number]>('ChatGPT');
	const chat = $derived(chats[picked] ?? chats[0]);
	/** 0 asked, 1 thinking, then one per step, then the reply. The page starts on the finished chat. */
	let beat = $state(9);
	const done = $derived(beat >= chat.steps.length + 2);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onScreen = false;
	let touched = false;

	function run(from: number) {
		clearTimeout(timer);
		beat = from;
		if (!onScreen) return;
		if (!done) timer = setTimeout(() => run(from + 1), from === 0 ? 500 : 800);
		else if (!touched)
			timer = setTimeout(() => {
				picked = (picked + 1) % chats.length;
				run(0);
			}, 5200);
	}
	function play(visible: boolean) {
		onScreen = visible;
		clearTimeout(timer);
		if (visible) run(done ? (touched ? beat : 0) : beat);
	}
	function pick(index: number) {
		touched = true;
		picked = index;
		// Without motion the answer is simply there.
		run(onScreen ? 0 : 9);
	}
	$effect(() => () => clearTimeout(timer));
</script>

<section class="assistants" aria-labelledby="assistants-title">
	<div class="words" use:reveal>
		<h2 id="assistants-title" class="landing-title">Tell Claude or ChatGPT what to post</h2>
		<p>
			It reads your calendar, writes the posts and books the slots. You decide how much it may do.
		</p>
		<ul>
			{#each chats as item, index (item.ask)}
				<li>
					<button type="button" aria-pressed={picked === index} onclick={() => pick(index)}>
						{item.ask}
					</button>
				</li>
			{/each}
		</ul>
		<a class="focus-ring marketing-link" href="https://openpo.st/docs/mcp" data-sveltekit-reload>
			Connect your assistant <ArrowRight size={16} aria-hidden="true" />
		</a>
	</div>

	<div class="wall" use:reveal={{ delay: STAGGER_MS }}>
		<div class="window" role="group" aria-label="Sample chat" use:live={play}>
			<div class="bar">
				<div class="switch" role="group" aria-label="Assistant">
					{#each assistants as name (name)}
						<button
							type="button"
							aria-pressed={assistant === name}
							onclick={() => (assistant = name)}
						>
							{@render mark(name)}
							{name}
						</button>
					{/each}
				</div>
				<span class="sample">Sample chat</span>
			</div>
			{#key picked}
				<div class="chat">
					<p class="ask">{chat.ask}</p>
					<div class="answer">
						<span class="who">
							{#if beat > 0 && !done}<Thinking />{:else}{@render mark(assistant)}{/if}
						</span>
						<div class="said">
							<ul class="steps">
								{#each chat.steps as step, index (step)}
									<li class:shown={beat >= index + 2}>
										<img src="/assets/brand/logo.svg" alt="" width="18" height="18" />
										{step}
										<Check size={16} strokeWidth={2.5} aria-hidden="true" />
									</li>
								{/each}
							</ul>
							<p class="reply" class:shown={done}>{chat.reply}</p>
							<ul class="posts" class:shown={done}>
								{#each chat.posts as post (post.text)}
									<li>
										<span class="networks">
											{#each post.networks as platform (platform)}
												<PostizSocialLogo {platform} />
											{/each}
										</span>
										<b>{post.when}</b>
										<p>{post.text}</p>
									</li>
								{/each}
							</ul>
						</div>
					</div>
				</div>
			{/key}
		</div>
	</div>
</section>

{#snippet mark(name: (typeof assistants)[number])}
	{#if name === 'Claude'}
		<img class="mark" src="/assets/logos/ai/claude.svg" alt="" width="20" height="20" />
	{:else}
		<span class="mark mono" aria-hidden="true"></span>
	{/if}
{/snippet}

<style>
	.assistants {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 2rem clamp(2rem, 5vw, 4.5rem);
		align-items: center;
	}
	.words > p {
		max-width: 38ch;
		margin-top: 1rem;
		font-size: 1.125rem;
		line-height: 1.5;
		color: var(--muted-foreground);
	}
	.words > ul {
		display: grid;
		gap: 0.375rem;
		margin-block: 1.5rem 1rem;
		margin-inline: -0.875rem;
	}
	.words li button {
		width: 100%;
		min-height: 2.75rem;
		padding: 0.625rem 0.875rem;
		border-radius: 0.75rem;
		text-align: start;
		line-height: 1.4;
		color: var(--muted-foreground);
		transition:
			background-color 160ms ease-out,
			color 160ms ease-out;
	}
	.words li button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
		color: var(--foreground);
		font-weight: 550;
	}
	button {
		cursor: pointer;
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	.wall {
		overflow: clip;
		height: 34rem;
		padding: 1.25rem 1rem;
		border-radius: var(--landing-radius);
		background: url('/assets/marketing/coast-evening-1344.webp') 62% 44% / auto 190%;
	}
	.window {
		display: flex;
		flex-direction: column;
		height: 100%;
		overflow: clip;
		border-radius: 0.875rem;
		background: var(--card);
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--art-shade) 14%, transparent),
			0 1.5rem 3rem -0.5rem color-mix(in oklab, var(--art-shade) 45%, transparent);
	}
	.bar {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		padding: 0.625rem 0.875rem 0.625rem 0.625rem;
		border-bottom: 1px solid var(--border);
	}
	.switch {
		display: flex;
		gap: 0.125rem;
	}
	.switch button {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.25rem;
		padding-inline: 0.625rem 0.75rem;
		border-radius: 0.5625rem;
		font-size: 0.9375rem;
		font-weight: 550;
		color: var(--muted-foreground);
	}
	.switch button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 8%, transparent);
		color: var(--foreground);
	}
	.sample {
		font-size: 0.8125rem;
		color: var(--muted-foreground);
		white-space: nowrap;
	}
	.mark {
		display: block;
		flex: none;
		width: 1.25rem;
		height: 1.25rem;
	}
	.mono {
		background: var(--foreground);
		mask: url('/assets/logos/ai/chatgpt-white.svg') center / contain no-repeat;
	}
	.chat {
		display: grid;
		flex: 1;
		align-content: start;
		gap: 1.25rem;
		padding: 1.25rem;
	}
	.ask {
		justify-self: end;
		max-width: 24rem;
		margin-inline-start: 2.5rem;
		padding: 0.6875rem 1rem;
		border-radius: 1.125rem;
		background: color-mix(in oklab, var(--foreground) 8%, var(--card));
		line-height: 1.45;
	}
	.answer {
		display: grid;
		grid-template-columns: 1.5rem minmax(0, 1fr);
		gap: 0.75rem;
	}
	.who {
		display: grid;
		place-items: center;
		height: 1.5rem;
	}
	.said {
		display: grid;
		gap: 0.875rem;
	}
	.steps {
		display: grid;
		gap: 0.5rem;
		font-size: 0.9375rem;
		color: var(--muted-foreground);
	}
	.steps li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 1.5rem;
	}
	.steps img {
		border-radius: 0.25rem;
	}
	.steps li :global(svg) {
		color: var(--primary);
	}
	.reply {
		line-height: 1.5;
	}
	.posts {
		display: grid;
		gap: 0.625rem;
	}
	.posts li {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 0.625rem;
		padding: 0.75rem 0.875rem;
		border-radius: 0.875rem;
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 14%, transparent);
	}
	.posts p {
		grid-column: 1 / -1;
		line-height: 1.45;
	}
	.posts b {
		padding: 0.125rem 0.5rem;
		border-radius: 0.5rem;
		background: color-mix(in oklab, var(--primary) 13%, var(--card));
		font-size: 0.875rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: var(--primary);
	}
	.networks {
		display: flex;
		gap: 0.25rem;
	}
	.networks :global(img) {
		width: 1.375rem;
		height: 1.375rem;
		border-radius: 0.375rem;
	}
	/* Each line keeps its place, so the answer never moves while it is written. */
	.steps li,
	.reply,
	.posts {
		opacity: 0;
		translate: 0 0.375rem;
	}
	.steps li.shown,
	.reply.shown,
	.posts.shown {
		opacity: 1;
		translate: 0;
		transition:
			opacity 260ms ease-out,
			translate 380ms var(--marketing-ease-out);
	}
	.posts.shown {
		transition-delay: 140ms;
	}
	@media (pointer: coarse) {
		.switch button {
			min-height: 2.75rem;
		}
	}
	@media (min-width: 40rem) {
		.wall {
			height: 33rem;
			padding: 1.75rem;
		}
		.chat {
			padding: 1.5rem;
		}
	}
	@media (min-width: 60rem) {
		.assistants {
			grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.steps li.shown,
		.reply.shown,
		.posts.shown {
			transition: none;
		}
	}
</style>
