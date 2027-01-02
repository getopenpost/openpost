<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { ditherSurface } from '@openpost/dither';
	import { externalHref } from '#lib/web-address.ts';
	import {
		appUrl,
		discordCommunityUrl,
		faqs as siteFaqs,
		managedTrialNote,
		plans,
		selfHostedDeploymentSummary
	} from '../_marketing';
	import { captures, type CaptureName } from '../_captures';
	import GitHubStarPill from '../_components/GitHubStarPill.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import PlatformGlyph from '../_components/PlatformGlyph.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import TrialButton from '../_components/TrialButton.svelte';
	import { reveal } from '../_components/motion/reveal';

	const agencyPlan = plans.find((plan) => plan.id === 'agency') ?? plans[plans.length - 1];
	const agencySignupUrl = `${appUrl}/register?plan=${agencyPlan.id}&billing_period=monthly`;
	const plural = (count: string, singular: string, pluralForm = `${singular}s`) =>
		Number(count.replaceAll(',', '')) === 1 ? singular : pluralForm;

	// A capture shown at one region: x, y, w, h are fractions of the full image.
	type Crop = {
		light: string;
		dark: string;
		width: number;
		height: number;
		x: number;
		y: number;
		w: number;
		h: number;
		alt: string;
		/** On phones the crop keeps at least this width and scrolls sideways, so its text stays readable. */
		phoneWidth: number;
	};
	const shot = (name: CaptureName, width = 2880, height = 1920) => ({
		light: captures[name].light,
		dark: captures[name].dark,
		width,
		height
	});
	const cropStyle = (crop: Crop) =>
		[
			`--ar: ${(crop.w * crop.width) / (crop.h * crop.height)}`,
			`--zoom: ${1 / crop.w}`,
			`--x: ${crop.x}`,
			`--y: ${crop.y}`,
			`--phone-width: ${crop.phoneWidth}px`
		].join('; ');

	const calendarCrop: Crop = {
		...shot('calendar-detail', 2128, 1492),
		// Four whole weeks, Monday to Thursday, cut on the grid lines.
		x: 0.0205,
		y: 0.2204,
		w: 0.547,
		h: 0.5991,
		phoneWidth: 560,
		alt: 'The OpenPost calendar for one workspace, with four weeks of scheduled posts and their times'
	};
	const reviewCrop: Crop = {
		...shot('review-inbox'),
		x: 0.222,
		y: 0.02,
		w: 0.725,
		h: 0.79,
		phoneWidth: 760,
		alt: 'The Review page as a client sees it: an Instagram post with a photo of a green ceramic cup, the note from the person who sent it, a feedback box, Approve this version, Request changes and Approve all'
	};
	const teamCrop: Crop = {
		...shot('team'),
		x: 0.405,
		y: 0.365,
		w: 0.535,
		h: 0.3,
		phoneWidth: 640,
		alt: 'Workspace members in OpenPost: an editor, a client, an admin and a viewer, each with their role'
	};

	// Three example workspaces. Each holds its own accounts and people; the names are examples.
	const exampleWorkspaces = [
		{
			name: 'Pottery studio',
			tone: 'mint',
			channels: ['instagram', 'facebook'],
			people: ['You, admin', 'Your writer, editor', 'Owner, client']
		},
		{
			name: 'Bike shop',
			tone: 'blue',
			channels: ['instagram', 'tiktok', 'youtube'],
			people: ['You, admin', 'Shop manager, client']
		},
		{
			name: 'Design studio',
			tone: 'lilac',
			channels: ['linkedin', 'x', 'bluesky'],
			people: ['You, admin', 'Your writer, editor', 'Founder, client']
		}
	] as const;

	const clientCan = [
		'Approve a post or ask for changes',
		'See scheduled and published posts',
		'Approve the whole batch in one click'
	];
	const clientCannot = [
		'Write or edit posts',
		'Schedule or publish',
		'Open other drafts, media or accounts (with review-only access)'
	];

	const planRows = [
		{ label: 'Client workspaces', value: (plan: (typeof plans)[number]) => plan.workspaces },
		{ label: 'People per workspace', value: (plan: (typeof plans)[number]) => plan.seats },
		{
			label: 'Social accounts per workspace',
			value: (plan: (typeof plans)[number]) => plan.accounts
		},
		{
			label: 'Scheduled posts / month per workspace',
			value: (plan: (typeof plans)[number]) => plan.posts
		},
		{ label: 'Media per workspace', value: (plan: (typeof plans)[number]) => plan.storage },
		{
			label: 'Price',
			value: (plan: (typeof plans)[number]) => `${plan.price}/month or ${plan.annualPrice}/year`
		}
	];

	// Questions about clients come from the site FAQ, plus two this page has always answered.
	const faqs = [
		...siteFaqs
			.filter((item) => item.id === 'agency-clients' || item.id === 'client-approval')
			.map(({ question, answer }) => ({ question, answer })),
		{
			question: 'Does my client need a paid account?',
			answer: `No. They join their workspace as an Approver, using one of the ${agencyPlan.seats} ${plural(agencyPlan.seats, 'seat')} in that workspace on the ${agencyPlan.name} plan. Pending invites count toward that limit too.`
		},
		{
			question: `What if I have more than ${agencyPlan.workspaces} ${plural(agencyPlan.workspaces, 'client')}?`,
			answer: `${agencyPlan.name} includes ${agencyPlan.workspaces} ${plural(agencyPlan.workspaces, 'workspace')}. Message us before you buy if you need more.`
		}
	];
</script>

{#snippet capture(crop: Crop, label: string, eager = false)}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div class="crop-scroll focus-ring" role="region" aria-label={label} tabindex="0">
		<div class="crop" style={cropStyle(crop)}>
			<ThemeImage
				lightSrc={crop.light}
				darkSrc={crop.dark}
				alt={crop.alt}
				width={crop.width}
				height={crop.height}
				loading={eager ? 'eager' : 'lazy'}
			/>
		</div>
	</div>
{/snippet}

<div class="marketing-shell">
	<PageHero>
		{#snippet title()}Stop chasing approvals by email on <HeroAccent>Thursday night</HeroAccent
			>{/snippet}
		{#snippet lead()}
			Give each client their own workspace and one review page. The posts you send them can’t be
			scheduled until they sign off.
		{/snippet}
		{#snippet actions()}
			<TrialButton href={agencySignupUrl} variant="focal">Start your free trial</TrialButton><a
				class="focus-ring marketing-link"
				href={resolve('/pricing')}>Compare plans <ArrowUpRight size={16} /></a
			>
			<p class="trial-note">{managedTrialNote}</p>
		{/snippet}
		{#snippet aside()}
			<div class="hero-plan" data-dither-panel use:ditherSurface>
				<p class="hero-plan-name">{agencyPlan.name} plan</p>
				<p class="hero-plan-price">{agencyPlan.price}<span>/month</span></p>
				<ul>
					<li>
						<strong>{agencyPlan.workspaces}</strong> client {plural(
							agencyPlan.workspaces,
							'workspace'
						)}
					</li>
					<li>
						<strong>{agencyPlan.seats}</strong>
						{plural(agencyPlan.seats, 'person', 'people')} in each
					</li>
					<li>Every feature in every workspace</li>
				</ul>
			</div>
		{/snippet}
	</PageHero>
</div>

<section class="marketing-shell section-pad week" aria-labelledby="week-title">
	<div class="section-head" use:reveal>
		<h2 id="week-title" class="section-heading">Monday to sign-off</h2>
		<p class="section-lead">One workspace per client, and one page where they approve.</p>
	</div>

	<ol class="steps">
		<li class="step" aria-labelledby="step-1-title">
			<div class="step-copy" use:reveal>
				<p class="step-number">Step 1</p>
				<h3 id="step-1-title">One workspace per client</h3>
				<p>
					Each client gets their own accounts, posts, media and people. You can’t accidentally post
					to the wrong brand.
				</p>
			</div>
			<figure class="step-visual" use:reveal={{ kind: 'fade' }}>
				<ul class="workspaces">
					{#each exampleWorkspaces as workspace (workspace.name)}
						<li class="workspace {workspace.tone}" data-dither-panel use:ditherSurface>
							<p class="workspace-name">{workspace.name}</p>
							<p class="workspace-label">Accounts</p>
							<ul class="workspace-channels">
								{#each workspace.channels as channel (channel)}
									<li><PlatformGlyph platform={channel} class="size-5" /></li>
								{/each}
							</ul>
							<p class="workspace-label">People</p>
							<ul class="workspace-people">
								{#each workspace.people as person (person)}<li>{person}</li>{/each}
							</ul>
						</li>
					{/each}
				</ul>
				<figcaption>Three sample workspaces, each with its own accounts and people.</figcaption>
			</figure>
		</li>

		<li class="step step--flip" aria-labelledby="step-2-title">
			<div class="step-copy" use:reveal>
				<p class="step-number">Step 2</p>
				<h3 id="step-2-title">Write the week on their calendar</h3>
				<p>
					Switch workspaces, write each post once with a version per network, and lay out their
					week.
				</p>
			</div>
			<figure class="step-visual" use:reveal={{ kind: 'fade' }}>
				{@render capture(calendarCrop, 'Calendar screenshot')}
				<figcaption>One client’s calendar, separate from the rest.</figcaption>
			</figure>
		</li>

		<li class="step step--wide" aria-labelledby="step-3-title">
			<div class="step-copy" use:reveal>
				<p class="step-number">Step 3</p>
				<h3 id="step-3-title">Send the batch to one review page</h3>
				<p>
					Select the week’s drafts and send them together. Your client gets one email and sees every
					post waiting on their Review page.
				</p>
				<ul class="step-points">
					<li>
						<Check size={18} aria-hidden="true" />Approve one post, ask for edits, or approve all
					</li>
					<li>
						<Check size={18} aria-hidden="true" />Feedback sits right next to the post while you
						revise it
					</li>
					<li>
						<Check size={18} aria-hidden="true" />A post you send can’t be scheduled until its
						current version is approved
					</li>
				</ul>
			</div>
			<figure class="step-visual review-visual" use:reveal={{ kind: 'fade' }}>
				{@render capture(reviewCrop, 'Review page screenshot')}
				<figcaption>Your client’s Review page, waiting for sign-off.</figcaption>
			</figure>
		</li>

		<li class="step" aria-labelledby="step-4-title">
			<div class="step-copy" use:reveal>
				<p class="step-number">Step 4</p>
				<h3 id="step-4-title">Clients only see what you send</h3>
				<p>
					Give your client the Approver role. Review-only access hides rough drafts and limits them
					to sent, scheduled and published posts.
				</p>
				<div class="role-lists">
					<div>
						<p class="role-title">Your client can</p>
						<ul>
							{#each clientCan as item (item)}<li>
									<Check size={16} aria-hidden="true" />{item}
								</li>{/each}
						</ul>
					</div>
					<div class="cannot">
						<p class="role-title">Your client can’t</p>
						<ul>
							{#each clientCannot as item (item)}<li>
									<X size={16} aria-hidden="true" />{item}
								</li>{/each}
						</ul>
					</div>
				</div>
			</div>
			<figure class="step-visual" use:reveal={{ kind: 'fade' }}>
				{@render capture(teamCrop, 'Members screenshot')}
				<figcaption>Workspace members and their roles.</figcaption>
			</figure>
		</li>
	</ol>
</section>

<section class="plan-section section-pad" aria-labelledby="plan-title">
	<div class="marketing-shell">
		<div class="section-head" use:reveal>
			<h2 id="plan-title" class="section-heading">What each client workspace gets</h2>
			<p class="section-lead">
				Every plan has the same features. You only pay for more workspaces and people.
			</p>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div
			class="math-table-wrap focus-ring"
			role="region"
			aria-label="Hosted plans for agencies"
			tabindex="0"
			use:reveal
		>
			<table class="math-table">
				<caption class="sr-only">Hosted plans for agencies</caption>
				<thead>
					<tr>
						<td></td>
						{#each plans as plan (plan.id)}
							<th scope="col" class:highlight={plan.id === agencyPlan.id}>{plan.name}</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each planRows as row (row.label)}
						<tr>
							<th scope="row">{row.label}</th>
							{#each plans as plan (plan.id)}
								<td class:highlight={plan.id === agencyPlan.id}>{row.value(plan)}</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
		<p class="table-note">
			Fair-use caps. Need more room? <a
				class="focus-ring font-medium text-foreground underline underline-offset-4"
				href="/contact">Tell us</a
			> and we’ll raise them.
		</p>

		<div class="plan-close" use:reveal>
			<div class="plan-line" data-dither-panel use:ditherSurface>
				<p class="plan-line-title">
					{agencyPlan.name} is {agencyPlan.price}/month for {agencyPlan.workspaces}
					{plural(agencyPlan.workspaces, 'client')} and {agencyPlan.seats}
					{plural(agencyPlan.seats, 'person', 'people')} each.
				</p>
				<div class="plan-line-actions">
					<TrialButton href={agencySignupUrl}>Start your free trial</TrialButton>
					<p class="trial-note">{managedTrialNote}</p>
				</div>
			</div>
		</div>
	</div>
</section>

<section class="marketing-shell section-pad" aria-labelledby="proof-title">
	<div class="section-head" use:reveal>
		<h2 id="proof-title" class="section-heading">Open source, if you ever want to host it</h2>
		<p class="section-lead">Read the code, or run it on your own server anytime.</p>
	</div>
	<ul class="proof" use:reveal>
		<li>
			<h3>Public code</h3>
			<p>Every line is on GitHub under AGPL-3.0.</p>
			<GitHubStarPill label="Star on GitHub" />
		</li>
		<li>
			<h3>Self-host for {selfHostedDeploymentSummary.softwareFee}</h3>
			<p>Run it on your own server with no software fee.</p>
			<a
				class="focus-ring marketing-link"
				href={externalHref(selfHostedDeploymentSummary.docsUrl)}
				data-sveltekit-reload>Self-hosting guide <ArrowUpRight size={16} /></a
			>
		</li>
		<li>
			<h3>Ask the builder</h3>
			<p>Rodrigo builds OpenPost and answers on Discord himself.</p>
			<a
				class="focus-ring marketing-link"
				href={discordCommunityUrl}
				target="_blank"
				rel="noreferrer">Join Discord <ArrowUpRight size={16} /></a
			>
		</li>
	</ul>
</section>

<section class="marketing-shell section-pad" aria-labelledby="agency-faq-title">
	<div class="faq-grid" use:reveal>
		<h2 id="agency-faq-title" class="section-heading">Before you move clients over</h2>
		<div class="faq-list">
			{#each faqs as item (item.question)}
				<details>
					<summary class="focus-ring">{item.question}</summary>
					<p>{item.answer}</p>
				</details>
			{/each}
		</div>
	</div>
</section>

<style>
	.marketing-shell {
		overflow-wrap: anywhere;
	}
	.trial-note {
		flex-basis: 100%;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.hero-plan {
		padding: 2rem;
		border-radius: 1rem;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.hero-plan-name {
		font-size: 0.9375rem;
		font-weight: 600;
	}
	.hero-plan-price {
		margin-top: 0.75rem;
		font-size: clamp(3rem, 6vw, 4.5rem);
		font-weight: 550;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	.hero-plan-price span {
		display: inline-block;
		font-size: 1rem;
		font-weight: 500;
		letter-spacing: 0;
	}
	.hero-plan ul {
		display: grid;
		gap: 0.5rem;
		margin-top: 1.5rem;
		padding-top: 1.25rem;
		border-top: 1px solid color-mix(in oklch, currentColor 25%, transparent);
		font-size: 1rem;
	}

	/* The hero already ends with its own padding; the first section only needs a short gap. */
	.week {
		padding-top: clamp(1rem, 2vw, 1.5rem);
	}
	.steps {
		display: grid;
		gap: clamp(4rem, 8vw, 7rem);
		padding: 0;
		list-style: none;
	}
	.step {
		display: grid;
		gap: 2rem;
		align-items: center;
	}
	.step-copy {
		display: grid;
		gap: 1rem;
		align-content: start;
	}
	.step-number {
		font-size: 0.875rem;
		font-weight: 600;
		color: var(--muted-foreground);
	}
	.step h3 {
		font-size: clamp(1.625rem, 2.6vw, 2.25rem);
		font-weight: 550;
		line-height: 1.15;
		letter-spacing: -0.03em;
		text-wrap: balance;
	}
	.step-copy > p:not(.step-number) {
		max-width: 52ch;
		font-size: 1.0625rem;
		line-height: 1.65;
	}
	.step-points,
	.role-lists ul {
		display: grid;
		gap: 0.75rem;
		padding: 0;
		list-style: none;
		font-size: 1rem;
		line-height: 1.5;
	}
	.step-points li,
	.role-lists li {
		display: flex;
		gap: 0.625rem;
		align-items: baseline;
	}
	.step-points :global(svg),
	.role-lists :global(svg) {
		flex-shrink: 0;
		transform: translateY(0.1875rem);
	}
	.role-lists {
		display: grid;
		gap: 1.5rem;
		margin-top: 0.5rem;
	}
	.role-title {
		margin-bottom: 0.75rem;
		font-weight: 600;
	}
	.role-lists .cannot li {
		color: var(--muted-foreground);
	}
	.step-visual {
		min-width: 0;
		margin: 0;
	}
	.step-visual figcaption,
	.table-note {
		margin-top: 0.875rem;
		font-size: 0.875rem;
		line-height: 1.5;
		color: var(--muted-foreground);
	}

	.crop-scroll {
		border: 1px solid var(--border);
		border-radius: 0.875rem;
		overflow: hidden;
		background: var(--card, var(--background));
	}
	.crop {
		position: relative;
		aspect-ratio: var(--ar);
		overflow: hidden;
	}
	.crop :global(img) {
		display: block;
		width: calc(var(--zoom) * 100%);
		max-width: none;
		height: auto;
		translate: calc(var(--x) * -100%) calc(var(--y) * -100%);
	}
	/* On phones a capture keeps a readable size and scrolls sideways instead of shrinking. */
	@media (max-width: 47.99rem) {
		.crop-scroll {
			overflow-x: auto;
			overscroll-behavior-x: contain;
		}
		.crop {
			width: var(--phone-width);
		}
	}

	.workspaces {
		display: grid;
		gap: 0.75rem;
		padding: 0;
		list-style: none;
	}
	.workspace {
		display: grid;
		gap: 0.5rem;
		padding: 1.25rem 1.5rem;
		border-radius: 1rem;
	}
	.workspace.mint {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.workspace.blue {
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.workspace.lilac {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.workspace-name {
		font-size: 1.125rem;
		font-weight: 600;
	}
	.workspace-label {
		margin-top: 0.25rem;
		font-size: 0.8125rem;
		font-weight: 600;
		opacity: 0.8;
	}
	.workspace-channels,
	.workspace-people {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		padding: 0;
		list-style: none;
	}
	.workspace-channels li {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 0.625rem;
		background: var(--background);
		color: var(--foreground);
	}
	.workspace-people li {
		padding: 0.25rem 0.625rem;
		border: 1px solid color-mix(in oklch, currentColor 30%, transparent);
		border-radius: 999px;
		font-size: 0.875rem;
	}

	.plan-section {
		background: var(--marketing-section);
	}
	.math-table-wrap {
		overflow-x: auto;
		border-radius: 0.75rem;
	}
	.math-table {
		width: 100%;
		min-width: 34rem;
		border-collapse: collapse;
		font-size: 1rem;
		text-align: left;
	}
	.math-table th,
	.math-table td {
		padding: 0.875rem 1rem;
		border-bottom: 1px solid var(--border);
	}
	.math-table thead th {
		font-weight: 600;
	}
	.math-table tbody th {
		font-weight: 500;
		color: var(--muted-foreground);
	}
	.math-table .highlight {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
		font-weight: 600;
	}
	.plan-close {
		display: grid;
		gap: 2rem;
		margin-top: clamp(2.5rem, 5vw, 4rem);
	}
	.plan-line {
		display: grid;
		gap: 1.5rem;
		align-content: center;
		padding: clamp(1.5rem, 4vw, 2.5rem);
		border-radius: 1rem;
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.plan-line-title {
		font-size: clamp(1.375rem, 2.4vw, 1.875rem);
		font-weight: 550;
		line-height: 1.2;
		letter-spacing: -0.025em;
		text-wrap: balance;
	}
	.plan-line .trial-note {
		margin-top: 0.75rem;
		color: inherit;
	}
	.proof {
		display: grid;
		gap: 1rem;
		padding: 0;
		list-style: none;
	}
	.proof li {
		display: grid;
		gap: 0.75rem;
		align-content: start;
		justify-items: start;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
	}
	.proof h3 {
		font-size: 1.25rem;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	.proof p {
		font-size: 1rem;
		line-height: 1.6;
	}

	.faq-grid {
		display: grid;
		gap: 2rem;
	}
	@media (max-width: 30rem) {
		.hero-plan,
		.proof li,
		.plan-line {
			padding-inline: min(7vw, 1.5rem);
		}
	}
	@media (min-width: 48rem) {
		.role-lists {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.workspaces {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.plan-line {
			grid-template-columns: minmax(0, 1fr) auto;
			align-items: center;
			column-gap: 3rem;
		}
		.proof {
			grid-template-columns: repeat(3, minmax(0, 1fr));
			gap: 1.5rem;
		}
		.faq-grid {
			grid-template-columns: 1fr 1.6fr;
			gap: 4rem;
		}
	}
	@media (min-width: 64rem) {
		.step {
			grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
			gap: 4rem;
		}
		.step--flip {
			grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr);
		}
		.step--flip .step-copy {
			order: 2;
		}
		.step--wide {
			grid-template-columns: 1fr;
			gap: 2.5rem;
		}
		.step--wide .step-copy {
			grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
			column-gap: 4rem;
		}
		.step--wide .step-copy > * {
			grid-column: 1;
		}
		.step--wide .step-copy > .step-points {
			grid-column: 2;
			grid-row: 2 / span 2;
			align-self: end;
		}
	}
</style>
