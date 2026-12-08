<script lang="ts">
	import type { Component } from 'svelte';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Images from '@lucide/svelte/icons/images';
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import Repeat2 from '@lucide/svelte/icons/repeat-2';
	import Laugh from '@lucide/svelte/icons/laugh';
	import SquareTerminal from '@lucide/svelte/icons/square-terminal';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import FeatureRow, { type FeatureCapture } from './landing/FeatureRow.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';
	import { captures, captureSrcset, type CaptureName } from '../_captures';

	function capture(
		name: CaptureName,
		width: number,
		height: number,
		alt: string,
		crop: FeatureCapture['crop'],
		mobileCrop: FeatureCapture['mobileCrop']
	): FeatureCapture {
		return {
			light: captures[name].light,
			dark: captures[name].dark,
			lightSrcset: captureSrcset(name, 'light', width),
			darkSrcset: captureSrcset(name, 'dark', width),
			alt,
			width,
			height,
			crop,
			mobileCrop
		};
	}

	const rows = [
		{
			id: 'feature-plan',
			title: 'Plan the week in one calendar.',
			text: 'See every scheduled post across your channels, then fill the gaps without opening another tab.',
			points: [
				'Pick a time or the next free queue slot',
				'Stagger posts across accounts',
				'Get a reminder when a queue runs low'
			],
			href: 'https://openpo.st/docs/guides/scheduling',
			link: 'Plan your publishing',
			tone: 'mint',
			capture: capture(
				'calendar-detail',
				2128,
				1492,
				'OpenPost calendar showing scheduled posts across channels',
				{ x: 919, y: 45, w: 1164, h: 952, open: 'bottom' },
				{ x: 919, y: 329, w: 580, h: 668, open: 'bottom' }
			)
		},
		{
			id: 'feature-write',
			title: 'Start with an idea. Or find one.',
			text: 'Write it yourself or explore ideas with AI. Then adjust the post for each account before it goes out.',
			points: [
				'Generate ideas and compare drafts',
				'See each draft as the post it would become',
				'Save account groups as Social Sets'
			],
			href: 'https://openpo.st/docs/guides/ideas',
			link: 'Explore AI writing',
			tone: 'blue',
			capture: capture(
				'ideas',
				2880,
				1920,
				'A draft post in OpenPost Ideas, shown as the Facebook post it would become, with a Use this post button',
				{ x: 634, y: 426, w: 1045, h: 772, open: 'bottom' },
				{ x: 634, y: 426, w: 676, h: 772, open: 'right' }
			)
		},
		{
			id: 'feature-analytics',
			title: 'See what people respond to.',
			text: 'Follow views, reach, and engagement from your connected platforms in one place.',
			points: [
				'Compare how each post did',
				'Track how your audience changes',
				'Start a new draft from an old post'
			],
			href: 'https://openpo.st/docs/guides/analytics',
			link: 'Explore analytics',
			tone: 'lilac',
			capture: capture(
				'analytics-detail',
				2044,
				640,
				'Daily views chart in OpenPost analytics',
				{ x: 0, y: 0, w: 1090, h: 640, open: 'right' },
				{ x: 0, y: 0, w: 650, h: 640, open: 'right' }
			)
		},
		{
			id: 'feature-workflows',
			title: 'Turn updates into posts with Workflows.',
			text: 'A GitHub release, an RSS feed, or a schedule becomes a draft, ready for you to review.',
			points: [
				'Build on a visual canvas',
				'Add AI, conditions, and HTTP requests',
				'Review each post before it goes out'
			],
			href: 'https://openpo.st/docs/workflows',
			link: 'Build your first workflow',
			tone: 'mint',
			capture: capture(
				'workflows-detail',
				1888,
				408,
				'GitHub release connects to Create draft, then Review post in the workflow canvas',
				{ x: 50, y: 0, w: 1690, h: 408, open: 'none' },
				{ x: 50, y: 84, w: 1085, h: 240, open: 'none' }
			),
			wide: true
		},
		{
			id: 'feature-inbox',
			title: 'Answer everyone from one inbox.',
			text: 'Reply to comments and messages from supported connected accounts in one place.',
			points: [
				'Comments and messages, grouped by post',
				'Filter to what is still unread',
				'Reply without opening each network'
			],
			href: 'https://openpo.st/docs/guides/inbox',
			link: 'See inbox support',
			tone: 'blue',
			capture: capture(
				'inbox',
				2880,
				1920,
				'OpenPost Inbox with unread comments from Instagram and Facebook grouped under the posts they answer',
				{ x: 634, y: 432, w: 1200, h: 896, open: 'right' },
				{ x: 634, y: 432, w: 676, h: 454, open: 'right' }
			)
		}
	] as const;

	const extras: { title: string; text: string; href: string; link: string; icon: Component }[] = [
		{
			title: 'Your media library',
			text: 'Images, videos, fonts, and brand assets with tags and collections, ready to attach.',
			href: 'https://openpo.st/docs/guides/media-library',
			link: 'Organize your media',
			icon: Images
		},
		{
			title: 'Grow your network',
			text: 'Find people to follow on Bluesky and Mastodon, with mutual connections shown.',
			href: 'https://openpo.st/docs/guides/find-people',
			link: 'Explore Grow',
			icon: UserPlus
		},
		{
			title: 'Auto repost',
			text: 'Give a post another turn, with delays, engagement rules, and per-post overrides.',
			href: 'https://openpo.st/docs/workflows/runs#reposts',
			link: 'Set repost rules',
			icon: Repeat2
		},
		{
			title: 'Meme maker',
			text: 'Pick a template, write the captions, and swap in your images. Save it to Media or add it to a post.',
			href: 'https://openpo.st/docs/guides/media-library#add-media-to-a-post',
			link: 'Make a meme',
			icon: Laugh
		},
		{
			title: 'API, CLI, and MCP',
			text: 'Draft, schedule, and check results from scripts, the TypeScript SDK, n8n, or your AI assistant.',
			href: 'https://openpo.st/docs/automate',
			link: 'Connect your tools',
			icon: SquareTerminal
		},
		{
			title: 'Teams and security',
			text: 'Separate workspaces and roles, passkeys, two-factor sign-in, and session controls.',
			href: 'https://openpo.st/docs/guides/workspaces',
			link: 'Explore account security',
			icon: ShieldCheck
		}
	];
</script>

<section
	id="features"
	class="product-features marketing-shell section-pad"
	aria-labelledby="features-title"
>
	<div class="section-head" use:reveal>
		<h2 id="features-title" class="section-heading">
			From the first idea to the next conversation.
		</h2>
		<p class="section-lead">Write, schedule, publish, and follow up, all in one workspace.</p>
	</div>
	<div class="rows">
		{#each rows as row, index (row.id)}
			<FeatureRow {...row} flip={index % 2 === 1} />
		{/each}
	</div>
	<div class="extras">
		<h3 class="extras-title" use:reveal>Also in every plan</h3>
		<ul>
			{#each extras as extra, index (extra.title)}
				{@const Icon = extra.icon}
				<li use:reveal={{ delay: (index % 3) * STAGGER_MS, kind: 'fade' }}>
					<h4><Icon size={20} strokeWidth={1.75} aria-hidden="true" />{extra.title}</h4>
					<p>{extra.text}</p>
					<a class="focus-ring marketing-link" href={extra.href} data-sveltekit-reload
						>{extra.link} <ArrowUpRight size={16} aria-hidden="true" /></a
					>
				</li>
			{/each}
		</ul>
	</div>
</section>

<style>
	.product-features {
		scroll-margin-top: 4rem;
	}
	.rows {
		display: grid;
		gap: clamp(64px, 6vw, 80px);
	}
	.extras {
		margin-top: clamp(64px, 6vw, 88px);
		padding-top: 32px;
		border-top: 1px solid var(--border);
	}
	.extras-title {
		font-size: 22px;
		font-weight: 550;
		letter-spacing: -0.02em;
	}
	.extras ul {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 32px 48px;
		margin: 28px 0 0;
		padding: 0;
		list-style: none;
	}
	.extras li {
		display: flex;
		flex-direction: column;
		align-items: start;
	}
	h4 {
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 18px;
		font-weight: 550;
		letter-spacing: -0.015em;
	}
	h4 :global(svg) {
		flex: none;
	}
	.extras p {
		flex: 1;
		margin-top: 8px;
		color: var(--muted-foreground);
		font-size: 16px;
		line-height: 1.55;
	}
	.extras a {
		margin-top: 4px;
	}
	@media (max-width: 960px) {
		.extras ul {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	@media (max-width: 600px) {
		.extras ul {
			grid-template-columns: minmax(0, 1fr);
			gap: 28px;
		}
	}
</style>
