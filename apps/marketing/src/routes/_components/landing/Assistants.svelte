<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Globe from '@lucide/svelte/icons/globe';
	import Plus from '@lucide/svelte/icons/plus';
	import { live } from '../motion/live';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';

	/**
	 * Chats with an assistant that is connected to OpenPost, some with ChatGPT and some with Claude.
	 * Apart from the web search, every step is something the MCP tools do: read the week, read a
	 * post's numbers, save a draft, check it and schedule it. The chats take turns until someone
	 * picks one.
	 */
	const chats = [
		{
			assistant: 'ChatGPT',
			ask: 'We’re opening the shop Friday at 10. Tell everyone.',
			steps: [
				{ busy: 'Writing the posts', done: 'Wrote the posts', found: '5 networks' },
				{ busy: 'Checking the limits', done: 'Checked the limits', found: 'All fit' },
				{ busy: 'Scheduling', done: 'Scheduled', found: 'Friday 10:00' }
			],
			reply:
				'You’re **booked for Friday at 10**. X gets the short one, LinkedIn gets the story behind the glaze.',
			posts: [
				{
					networks: ['x', 'instagram', 'linkedin', 'threads', 'tiktok'],
					text: 'Kiln’s open. Twelve new cups, no two the same green.',
					when: 'Fri 10:00'
				}
			]
		},
		{
			assistant: 'Claude',
			ask: 'What are potters talking about today? Write my take on it.',
			steps: [
				{ busy: 'Searching the web', done: 'Searched the web', found: '9 pages', web: true },
				{ busy: 'Reading your posts', done: 'Read your posts', found: 'Last 20' },
				{ busy: 'Saving a draft', done: 'Saved a draft', found: 'Not scheduled' }
			],
			reply: 'Mostly **mugs designed by AI**. You make mugs by hand, so I kept your take short.',
			posts: [
				{
					networks: ['x', 'threads'],
					text: 'An AI designed a mug this week. Mine has a thumbprint in it.',
					when: 'Draft'
				}
			]
		},
		{
			assistant: 'ChatGPT',
			ask: 'Which post did best last month? Do another one like it.',
			steps: [
				{ busy: 'Reading last month', done: 'Read last month', found: '18 posts' },
				{ busy: 'Saving a draft', done: 'Saved a draft', found: 'Not scheduled' }
			],
			reply:
				'**The kiln opening**, by a long way. People love guessing, so the next one asks them to.',
			posts: [
				{
					networks: ['instagram', 'threads'],
					text: 'The kiln is full again. Guess how many greens this time.',
					when: 'Draft'
				}
			]
		},
		{
			assistant: 'Claude',
			ask: 'What’s empty next week? Fill it from my notes.',
			steps: [
				{ busy: 'Reading next week', done: 'Read next week', found: '2 empty days' },
				{ busy: 'Reading your notes', done: 'Read your notes', found: '6 ideas' },
				{ busy: 'Saving two drafts', done: 'Saved two drafts', found: 'Tue and Thu' }
			],
			reply: '**Tuesday and Thursday** were empty. Have a look before they go out.',
			posts: [
				{ networks: ['linkedin'], text: 'What a failed glaze costs, in euros.', when: 'Tue 9:00' },
				{ networks: ['x', 'bluesky'], text: 'Studio rules, written by the cat.', when: 'Thu 9:00' }
			]
		}
	] as const;
	const greetings = { ChatGPT: 'What’s on your mind today?', Claude: 'What’s the plan today?' };

	/** 0 typing, 1 thinking, then one per step, then the answer. The page starts on a finished chat. */
	const FINISHED = 9;
	const WORD_MS = 38;
	/** Time to read the finished chat before the next one is typed. */
	const READ_MS = 3200;
	let picked = $state(0);
	let beat = $state(FINISHED);
	let typed = $state('');
	let moving = $state(false);
	const chat = $derived(chats[picked] ?? chats[0]);
	const answered = $derived(beat >= chat.steps.length + 2);
	const words = $derived(
		chat.reply
			.split('**')
			.flatMap((part, index) =>
				part.split(/(?<= )/).flatMap((text) => (text ? [{ text, bold: index % 2 === 1 }] : []))
			)
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let turn = 0;
	let onScreen = false;
	let touched = false;

	/** Keystrokes with an uneven rhythm: a breath between words, a longer one after a full stop. */
	function gap(before: string | undefined, index: number) {
		const uneven = ((index * 37) % 11) * 3;
		if (before === '.' || before === '?') return 210;
		return 26 + uneven + (before === ' ' ? 34 : 0);
	}

	async function run() {
		const mine = ++turn;
		/** Resolves to false once another chat, or leaving the screen, has taken over. */
		const pause = (ms: number) =>
			new Promise<boolean>((resolve) => {
				clearTimeout(timer);
				timer = setTimeout(() => resolve(mine === turn), ms);
			});
		moving = true;
		typed = '';
		beat = 0;
		if (!(await pause(650))) return;
		for (let index = 0; index < chat.ask.length; index++) {
			typed = chat.ask.slice(0, index + 1);
			if (!(await pause(gap(chat.ask[index], index)))) return;
		}
		if (!(await pause(320))) return;
		beat = 1;
		if (!(await pause(1150))) return;
		for (let index = 0; index < chat.steps.length; index++) {
			beat = index + 2;
			if (!(await pause(820))) return;
		}
		beat = FINISHED;
		if (touched || !(await pause(words.length * WORD_MS + 5600))) return;
		picked = (picked + 1) % chats.length;
		void run();
	}
	function stop() {
		turn++;
		clearTimeout(timer);
	}
	/** Off screen, a chat goes back to its answer, so nobody arrives at an empty window. */
	function rest() {
		stop();
		moving = false;
		beat = FINISHED;
	}
	function play(visible: boolean) {
		onScreen = visible;
		if (!visible) return rest();
		if (touched) return;
		timer = setTimeout(() => {
			picked = (picked + 1) % chats.length;
			void run();
		}, READ_MS);
	}
	function pick(index: number) {
		touched = true;
		stop();
		picked = index;
		if (onScreen) return void run();
		// Without motion the answer is simply there.
		rest();
	}
	$effect(() => stop);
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
						{@render mark(item.assistant)}
						<span>{item.ask}</span>
					</button>
				</li>
			{/each}
		</ul>
		<a class="focus-ring marketing-link" href="https://openpo.st/docs/mcp" data-sveltekit-reload>
			Connect your assistant <ArrowRight size={16} aria-hidden="true" />
		</a>
	</div>

	<div class="wall" use:reveal={{ delay: STAGGER_MS }}>
		<div
			class="window"
			class:claude={chat.assistant === 'Claude'}
			class:home={beat === 0}
			class:moving
			role="group"
			aria-label="Chat with {chat.assistant}"
			use:live={play}
		>
			{#key picked}
				<div class="chat">
					<p class="ask" class:shown={beat > 0}>{chat.ask}</p>
					<div class="work">
						{#if beat === 1}
							<p class="thinking" aria-hidden="true">
								{@render mark(chat.assistant)}<span class="busy">Thinking</span>
							</p>
						{/if}
						<ul class="steps">
							{#each chat.steps as step, index (step.done)}
								{@const busy = beat === index + 2}
								<li class:shown={beat >= index + 2}>
									{#if 'web' in step}
										<Globe size={18} aria-hidden="true" />
									{:else}
										<img src="/assets/brand/logo.svg" alt="" width="18" height="18" />
									{/if}
									{#if busy}
										<b class="busy">{step.busy}</b>
									{:else}
										<b>{step.done}</b><span>{step.found}</span>
									{/if}
								</li>
							{/each}
						</ul>
					</div>
					<p class="reply" class:shown={answered}>
						{#each words as word, index (index)}<span
								class:bold={word.bold}
								style:--wait="{index * WORD_MS}ms">{word.text}</span
							>{/each}
					</p>
					<ul class="posts" class:shown={answered}>
						{#each chat.posts as post, index (post.text)}
							<li style:--wait="{words.length * WORD_MS + 160 + index * 160}ms">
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
			{/key}
			<div class="composer" aria-hidden="true">
				<p class="greeting">{@render mark(chat.assistant)}{greetings[chat.assistant]}</p>
				<p class="field">
					{#if beat === 0 && typed}{typed}{/if}{#if beat === 0}<i
						></i>{/if}{#if beat > 0 || !typed}<span
							>{beat > 0 ? `Reply to ${chat.assistant}` : 'Ask anything'}</span
						>{/if}
				</p>
				<div class="tools">
					<Plus size={20} />
					<span class="chip">
						<img src="/assets/brand/logo.svg" alt="" width="18" height="18" />OpenPost
					</span>
					<span class="send" class:ready={beat === 0 && typed}>
						<ArrowUp size={18} strokeWidth={2.25} />
					</span>
				</div>
			</div>
		</div>
	</div>
</section>

{#snippet mark(name: (typeof chats)[number]['assistant'])}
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
		display: grid;
		grid-template-columns: 1.25rem minmax(0, 1fr);
		gap: 0.75rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.625rem 0.875rem;
		border-radius: 0.75rem;
		text-align: start;
		line-height: 1.4;
		color: var(--muted-foreground);
		cursor: pointer;
		transition:
			background-color 160ms ease-out,
			color 160ms ease-out;
	}
	.words li .mark {
		margin-top: 0.0625rem;
	}
	.words li button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
		color: var(--foreground);
		font-weight: 550;
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	.wall {
		position: relative;
		overflow: clip;
		height: 41rem;
		padding: 1.25rem 1rem;
		border-radius: var(--landing-radius);
		content-visibility: auto;
	}
	.wall::before {
		position: absolute;
		inset: 0;
		background: url('/assets/marketing/coast-evening-1344.webp') 62% 44% / auto 190%;
		content: '';
	}
	/* Each assistant keeps its own paper and ink, so a glance tells which one is talking. */
	.window {
		--paper: #fff;
		--bubble: #f3f3f3;
		--field: #fff;
		--ink: #0d0d0d;
		--soft: #5f5f5f;
		--send: #0d0d0d;
		--send-ink: #fff;
		position: relative;
		height: 100%;
		overflow: clip;
		border-radius: 0.875rem;
		background: var(--paper);
		color: var(--ink);
		transition: background-color 400ms ease-out;
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--art-shade) 14%, transparent),
			0 1.5rem 3rem -0.5rem color-mix(in oklab, var(--art-shade) 45%, transparent);
	}
	.window.claude {
		--paper: #faf9f5;
		--bubble: #f0eee6;
		--ink: #141413;
		--soft: #5e5d59;
		--send: #c6613f;
	}
	:global(.dark) .window {
		--paper: #212121;
		--bubble: #323232;
		--field: #303030;
		--ink: #ececec;
		--soft: #b4b4b4;
		--send: #fff;
		--send-ink: #0d0d0d;
	}
	:global(.dark) .window.claude {
		--paper: #262624;
		--bubble: #141413;
		--field: #30302e;
		--ink: #faf9f5;
		--soft: #b7b5a9;
		--send: #c6613f;
		--send-ink: #fff;
	}
	.mark {
		display: block;
		flex: none;
		width: 1.25rem;
		height: 1.25rem;
	}
	.mono {
		background: currentcolor;
		mask: url('/assets/logos/ai/chatgpt-white.svg') center / contain no-repeat;
	}

	/* The empty chat: a greeting with the composer under it, in the middle of the window. */
	.greeting {
		position: absolute;
		inset: auto 0 calc(100% + 1.25rem);
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 0.625rem;
		font-size: clamp(1.25rem, 5vw, 1.625rem);
		font-weight: 500;
		letter-spacing: -0.02em;
		opacity: 0;
		transition: opacity 140ms ease-out;
	}
	.home .greeting {
		opacity: 1;
	}
	.claude .greeting,
	.claude .reply {
		font-family: ui-serif, Georgia, 'Times New Roman', serif;
	}
	.claude .greeting {
		font-weight: 400;
	}
	.composer {
		position: absolute;
		inset: auto 0.875rem 0.875rem;
		padding: 0.8125rem 0.75rem 0.625rem 1rem;
		border-radius: 1.375rem;
		background: var(--field);
		box-shadow:
			0 0 0 1px color-mix(in oklab, var(--ink) 12%, transparent),
			0 0.5rem 1.5rem -0.25rem color-mix(in oklab, var(--ink) 12%, transparent);
	}
	.moving .composer {
		transition: bottom 460ms cubic-bezier(0.5, 0, 0.2, 1);
	}
	.home .composer {
		bottom: calc(50% - 3.25rem);
	}
	.field {
		min-height: 1.5rem;
		line-height: 1.45;
	}
	.field span {
		color: var(--soft);
	}
	.field i {
		display: inline-block;
		width: 1.5px;
		height: 1.25rem;
		margin-inline: 1px;
		vertical-align: -0.25rem;
		background: var(--ink);
		animation: blink 1.05s steps(2, jump-none) infinite;
	}
	.tools {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		margin-top: 0.625rem;
		color: var(--soft);
	}
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4375rem;
		height: 1.875rem;
		padding-inline: 0.4375rem 0.6875rem;
		border-radius: 999px;
		background: color-mix(in oklab, var(--primary) 13%, var(--field));
		font-size: 0.875rem;
		font-weight: 550;
		color: var(--ink);
	}
	.chip img,
	.steps img {
		border-radius: 0.25rem;
	}
	.send {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		margin-inline-start: auto;
		border-radius: 999px;
		background: var(--send);
		color: var(--send-ink);
		opacity: 0.3;
		transition: opacity 160ms ease-out;
	}
	.send.ready {
		opacity: 1;
	}

	.chat {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: 0.875rem;
		padding: 1rem;
	}
	.ask {
		justify-self: end;
		max-width: 24rem;
		margin-inline-start: 2rem;
		padding: 0.625rem 1rem;
		border-radius: 1.25rem;
		background: var(--bubble);
		line-height: 1.45;
		text-wrap: pretty;
		transform-origin: 100% 100%;
	}
	.work {
		position: relative;
	}
	.thinking {
		position: absolute;
		inset: 0 auto auto 0;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		height: 1.75rem;
		font-size: 0.9375rem;
	}
	.thinking .mark {
		animation: breathe 1.1s ease-in-out infinite alternate;
	}
	.claude .thinking .mark {
		animation: turn 2.4s cubic-bezier(0.6, 0, 0.4, 1) infinite;
	}
	.steps {
		display: grid;
		font-size: 0.9375rem;
		color: var(--soft);
	}
	.steps li {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 1.75rem;
		white-space: nowrap;
	}
	.steps li :global(:is(svg, img)) {
		flex: none;
		width: 1.125rem;
		height: 1.125rem;
	}
	.steps span {
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.steps b {
		font-weight: 550;
		color: var(--ink);
	}
	/* A light runs through the words while the assistant is still busy with them. */
	.steps .busy,
	.busy {
		background: linear-gradient(100deg, var(--soft) 38%, var(--ink) 50%, var(--soft) 62%) 130% 0 /
			260% 100%;
		background-clip: text;
		color: transparent;
		animation: shine 1.3s linear infinite;
	}
	.reply {
		line-height: 1.5;
		text-wrap: pretty;
	}
	.claude .reply {
		font-size: 1.0625rem;
		line-height: 1.45;
	}
	.reply .bold {
		font-weight: 650;
	}
	.posts {
		display: grid;
		gap: 0.5rem;
	}
	.posts li {
		display: grid;
		grid-template-columns: 1fr auto;
		align-items: center;
		gap: 0.4375rem 0.625rem;
		padding: 0.625rem 0.75rem;
		border-radius: 0.875rem;
		background: var(--field);
		box-shadow: 0 0 0 1px color-mix(in oklab, var(--ink) 14%, transparent);
	}
	.posts p {
		grid-column: 1 / -1;
		line-height: 1.4;
	}
	.posts b {
		padding: 0.125rem 0.5rem;
		border-radius: 0.5rem;
		background: color-mix(in oklab, var(--primary) 13%, var(--field));
		font-size: 0.8125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: color-mix(in oklab, var(--primary) 80%, var(--ink));
	}
	.networks {
		display: flex;
		gap: 0.25rem;
	}
	.networks :global(img) {
		width: 1.25rem;
		height: 1.25rem;
		border-radius: 0.3125rem;
	}

	/* Everything keeps its place, so nothing moves while the answer is written. */
	.ask,
	.steps li,
	.reply,
	.posts {
		opacity: 0;
	}
	.shown.shown {
		opacity: 1;
	}
	.moving .ask.shown {
		animation: pop 340ms var(--marketing-ease-out) 60ms both;
	}
	.moving .steps li.shown {
		animation: rise 260ms var(--marketing-ease-out) both;
	}
	.moving .reply.shown span {
		animation: rise 220ms ease-out var(--wait) both;
	}
	.moving .posts.shown li {
		animation: rise 420ms var(--marketing-ease-out) var(--wait) both;
	}
	@keyframes blink {
		to {
			opacity: 0;
		}
	}
	@keyframes shine {
		to {
			background-position: -70% 0;
		}
	}
	@keyframes breathe {
		to {
			opacity: 0.4;
			scale: 0.86;
		}
	}
	@keyframes turn {
		50% {
			scale: 0.8;
		}
		to {
			rotate: 180deg;
		}
	}
	@keyframes pop {
		from {
			opacity: 0;
			translate: 0 1.25rem;
			scale: 0.94;
		}
	}
	@keyframes rise {
		from {
			opacity: 0;
			translate: 0 0.375rem;
		}
	}
	@media (min-width: 40rem) {
		.wall {
			height: 37rem;
			padding: 1.75rem;
		}
		.chat {
			padding: 1.25rem;
		}
		.composer {
			inset-inline: 1.25rem;
			bottom: 1.125rem;
		}
	}
	@media (min-width: 60rem) {
		.assistants {
			grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr);
		}
	}
</style>
