<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import X from '@lucide/svelte/icons/x';
	import { ditherSurface } from '@openpost/dither';
	import { planCatalog } from '@openpost/plan-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { appUrl, managedTrialNote, selfHostedDeploymentSummary } from '../_marketing';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import ThemeImage from '../_components/ThemeImage.svelte';
	import { reveal, STAGGER_MS } from '../_components/motion/reveal';

	const agencyPlan = planCatalog.plans.find((plan) => plan.id === 'agency') ?? planCatalog.plans[0];
	const agencySignupUrl = `${appUrl}/register?plan=${agencyPlan.id}&billing_period=monthly`;
	const count = (value: number) => value.toLocaleString('en-US');
	const gigabytes = (bytes: number) => `${bytes / 1_000_000_000} GB`;

	// Shipped today: workspaces (plan-catalog limits), the Client role
	// (apps/server/internal/services/workspaceaccess/access.go roleMeetsLevel)
	// and client review (apps/server/internal/services/publicationauth/review.go).
	const workspaceParts = [
		'Connected social accounts',
		'Posts, drafts and the calendar',
		'Media library',
		'Members and their roles'
	];
	const clientCan = [
		'See the workspace’s posts and calendar',
		'Approve a post or request changes with feedback',
		'Connect or reconnect the client’s own social accounts'
	];
	const clientCannot = [
		'Write or edit posts',
		'Schedule or publish',
		'Disconnect accounts or change workspace settings'
	];

	// #557 Shipping in the same release. Remove an entry here if its slice slips.
	const clientReviewRelease: { title: string; detail: string }[] = [
		{
			title: 'One review page',
			detail:
				'Your client signs in to one page with every post waiting for them, with previews, Approve, Request changes and Approve all.'
		},
		{
			title: 'Send a batch',
			detail:
				'Select several drafts on Posts and send them together. Your client gets one email that links to the review page.'
		},
		{
			title: 'Review-only access',
			detail:
				'Turn it on per workspace to limit clients to posts sent to them plus scheduled and published posts, and stop them connecting accounts.'
		},
		{
			title: 'Feedback in the composer',
			detail: 'When your client requests changes, you see their feedback next to the post you edit.'
		}
	];

	// The review page screenshot shows the same release, so it ships with that entry.
	const showReviewPage = clientReviewRelease.some((item) => item.title === 'One review page');

	const planRows = planCatalog.plans.map((plan) => ({
		id: plan.id,
		name: plan.name,
		clients: plan.limits.workspaces,
		people: plan.limits.team_members,
		monthly: plan.monthly_price_usd,
		annual: plan.annual_price_usd
	}));

	const faqs = [
		{
			question: 'Does my client need a paid account?',
			answer: `No separate subscription. Your client signs in as a member of their workspace with the Client role, and takes one of the ${count(agencyPlan.limits.team_members)} member seats in that workspace on the ${agencyPlan.name} plan. A pending invitation also holds a seat.`
		},
		{
			question: 'Can one client see another client’s posts?',
			answer:
				'No. A client is a member of their own workspace only. Accounts, posts, media and members stay inside each workspace.'
		},
		{
			question: 'Do I have to send every post for approval?',
			answer:
				'No. Approval applies to posts you send to a client. An admin can require it for every post in a workspace, and then nothing there is scheduled or published without it.'
		},
		{
			question: 'What happens if I edit an approved post?',
			answer:
				'The approval no longer counts and any pending schedule is cancelled. Send the new version to your client again. Each decision stays in the review history.'
		},
		{
			question: `What if I have more than ${count(agencyPlan.limits.workspaces)} clients?`,
			answer: `The ${agencyPlan.name} plan includes ${count(agencyPlan.limits.workspaces)} workspaces. If you need more, contact us before you buy.`
		}
	];
</script>

<div class="marketing-shell">
	<PageHero align="start">
		{#snippet title()}One workspace<br /><HeroAccent>per client.</HeroAccent>{/snippet}
		{#snippet lead()}
			Keep every client’s accounts and posts apart, and let them approve the work before it goes
			out.
		{/snippet}
		{#snippet actions()}
			<Button href={agencySignupUrl} size="lg">
				Start your free trial
				<ArrowRight data-icon="inline-end" />
			</Button><a class="focus-ring text-link" href={resolve('/pricing')}
				>Compare plans <ArrowUpRight size={16} /></a
			>
			<p class="trial-note">{managedTrialNote}</p>
		{/snippet}
		{#snippet aside()}
			<div class="hero-math" data-dither-panel use:ditherSurface>
				<p class="eyebrow">{agencyPlan.name} plan</p>
				<p class="hero-math-number">{count(agencyPlan.limits.workspaces)}</p>
				<p>client workspaces</p>
				<p class="hero-math-sub">
					{count(agencyPlan.limits.team_members)} people in each, for ${count(
						agencyPlan.monthly_price_usd
					)} a month.
				</p>
			</div>
		{/snippet}
	</PageHero>
</div>

<section class="marketing-shell block" aria-labelledby="workspace-title">
	<div class="block-heading" use:reveal>
		<h2 id="workspace-title" class="marketing-heading">A workspace per client.</h2>
		<p class="marketing-copy">
			Each client gets a workspace of their own. Nothing in it shows up in another client’s.
		</p>
	</div>
	<div class="workspace-diagram" aria-hidden="true" use:reveal={{ kind: 'fade' }}>
		{#each ['Client A', 'Client B', 'Client C'] as name, index (name)}
			<div class="workspace-card" data-tone={index}>
				<p class="workspace-name">{name}</p>
				<ul>
					{#each workspaceParts as part (part)}<li>{part}</li>{/each}
				</ul>
			</div>
		{/each}
	</div>
	<ul class="sr-only">
		{#each workspaceParts as part (part)}<li>{part}, separate in every workspace</li>{/each}
	</ul>
	<p class="block-note">
		Accounts, posts and storage limits apply to each workspace on its own: {count(
			agencyPlan.limits.social_accounts
		)} social accounts, {count(agencyPlan.limits.scheduled_posts_monthly)} scheduled posts a month and
		{gigabytes(agencyPlan.limits.media_bytes_stored)} of media per client.
	</p>
</section>

<section class="approval-section section-pad" aria-labelledby="approval-title">
	<div class="marketing-shell">
		<div class="block-heading" use:reveal>
			<h2 id="approval-title" class="marketing-heading">Client approval.</h2>
			<p class="marketing-copy">
				Send a draft to your client. It can only be scheduled once they approve that exact version.
			</p>
		</div>
		{#if showReviewPage}
			<figure class="review-shot" use:reveal={{ kind: 'fade' }}>
				<ThemeImage
					lightSrc="/assets/screenshots/review-inbox-light.webp"
					darkSrc="/assets/screenshots/review-inbox-dark.webp"
					alt="The OpenPost Review page as a client sees it: an Instagram post with a photo of a green ceramic cup, sent by a team member with a note, ready to approve"
					width={2880}
					height={1920}
					loading="lazy"
				/>
				<figcaption>Your client’s review page, with every post waiting for them.</figcaption>
			</figure>
		{/if}
		<figure class="flow" use:reveal={{ kind: 'fade' }}>
			<ol class="flow-steps">
				<li class="flow-step" data-dither-panel use:ditherSurface>
					<span class="step-number">1</span><strong>Draft</strong><span>You write the post.</span>
				</li>
				<li class="flow-step" data-dither-panel use:ditherSurface>
					<span class="step-number">2</span><strong>Sent to client</strong><span
						>With a note, if you want.</span
					>
				</li>
				<li class="flow-step flow-branch">
					<p class="branch-title">
						<span class="step-number">3</span><strong>Client decides</strong>
					</p>
					<div class="branch approved" data-dither-panel use:ditherSurface>
						<Check size={18} aria-hidden="true" /><strong>Approved</strong>
					</div>
					<div class="branch changes" data-dither-panel use:ditherSurface>
						<X size={18} aria-hidden="true" /><strong>Changes requested</strong><span
							>Feedback goes back to step 1.</span
						>
					</div>
				</li>
				<li class="flow-step" data-dither-panel use:ditherSurface>
					<span class="step-number">4</span><strong>Scheduled</strong><span
						>You pick the time and it goes out.</span
					>
				</li>
			</ol>
			<figcaption>
				Diagram of the review flow. Editing an approved post sends it back for a new approval.
			</figcaption>
		</figure>
	</div>
</section>

<section class="marketing-shell block" aria-labelledby="client-view-title">
	<div class="block-heading" use:reveal>
		<h2 id="client-view-title" class="marketing-heading">What your client sees.</h2>
		<p class="marketing-copy">
			Invite your client with the Client role. They review the work, and the writing stays with you.
		</p>
	</div>
	<div class="role-grid" use:reveal>
		<div class="role-list can">
			<h3>Your client can</h3>
			<ul>
				{#each clientCan as item (item)}<li><Check size={16} aria-hidden="true" />{item}</li>{/each}
			</ul>
		</div>
		<div class="role-list cannot">
			<h3>Your client cannot</h3>
			<ul>
				{#each clientCannot as item (item)}<li><X size={16} aria-hidden="true" />{item}</li>{/each}
			</ul>
		</div>
	</div>
	{#if clientReviewRelease.length}
		<div class="release-grid">
			{#each clientReviewRelease as item, index (item.title)}
				<article use:reveal={{ delay: index * STAGGER_MS }}>
					<h3>{item.title}</h3>
					<p>{item.detail}</p>
				</article>
			{/each}
		</div>
	{/if}
</section>

<section class="marketing-shell block" aria-labelledby="plan-math-title">
	<div class="block-heading" use:reveal>
		<h2 id="plan-math-title" class="marketing-heading">The plan math.</h2>
		<p class="marketing-copy">
			Plans differ by how many workspaces and people you get. Every plan has the same features.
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
					<th scope="col">Plan</th>
					<th scope="col">Client workspaces</th>
					<th scope="col">People per workspace</th>
					<th scope="col">Price</th>
				</tr>
			</thead>
			<tbody>
				{#each planRows as row (row.id)}
					<tr class:highlight={row.id === agencyPlan.id}>
						<th scope="row">{row.name}</th>
						<td>{count(row.clients)}</td>
						<td>{count(row.people)}</td>
						<td>${count(row.monthly)}/month or ${count(row.annual)}/year</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<p class="block-note">
		People include you, your team and each client reviewer. Active members and pending invitations
		both count.
	</p>
</section>

<section class="marketing-shell self-host" aria-labelledby="self-host-title" use:reveal>
	<h2 id="self-host-title">Prefer to run it yourself?</h2>
	<p>
		OpenPost is open source. Self-hosting has a {selfHostedDeploymentSummary.softwareFee} software fee
		and runs the same product on your own server.
	</p>
	<a class="focus-ring text-link" href={selfHostedDeploymentSummary.docsUrl} data-sveltekit-reload
		>Review self-hosting <ArrowUpRight size={16} /></a
	>
</section>

<section class="marketing-shell block" aria-labelledby="agency-faq-title">
	<div class="faq-grid" use:reveal>
		<h2 id="agency-faq-title">Questions agencies ask.</h2>
		<div class="faq-list">
			{#each faqs as item (item.question)}
				<details>
					<summary class="focus-ring">{item.question}<span aria-hidden="true">+</span></summary>
					<p>{item.answer}</p>
				</details>
			{/each}
		</div>
	</div>
</section>

<style>
	.text-link {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	.trial-note {
		flex-basis: 100%;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.hero-math {
		padding: 2rem;
		border-radius: 1rem;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.hero-math .eyebrow {
		color: inherit;
	}
	.hero-math-number {
		margin-top: 1rem;
		font-size: clamp(3.5rem, 7vw, 5rem);
		font-weight: 550;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	.hero-math-sub {
		margin-top: 1rem;
		font-size: 0.9375rem;
		line-height: 1.6;
	}
	.block {
		padding-block: clamp(3.5rem, 7vw, 6rem);
	}
	.block-heading {
		display: grid;
		gap: 1rem;
		margin-bottom: 2.5rem;
	}
	.block-note {
		max-width: 68ch;
		margin-top: 1.5rem;
		font-size: 0.9375rem;
		line-height: 1.7;
		color: var(--muted-foreground);
	}
	.workspace-diagram {
		display: grid;
		gap: 1rem;
	}
	.workspace-card {
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--card, var(--background));
	}
	/* On phones the three workspaces sit side by side to swipe, instead of one long repeated stack. */
	@media (max-width: 47.99rem) {
		.workspace-diagram {
			display: flex;
			gap: 0.75rem;
			margin-inline: -1rem;
			padding-inline: 1rem;
			overflow-x: auto;
			scroll-snap-type: x mandatory;
			scroll-padding-inline: 1rem;
			scrollbar-width: none;
		}
		.workspace-diagram::-webkit-scrollbar {
			display: none;
		}
		.workspace-card {
			flex: 0 0 72%;
			scroll-snap-align: start;
		}
	}
	.workspace-card[data-tone='0'] {
		border-top: 4px solid var(--marketing-mint-ink);
	}
	.workspace-card[data-tone='1'] {
		border-top: 4px solid var(--marketing-blue-ink);
	}
	.workspace-card[data-tone='2'] {
		border-top: 4px solid var(--marketing-lilac-ink);
	}
	.workspace-name {
		font-weight: 600;
	}
	.workspace-card ul {
		display: grid;
		gap: 0.5rem;
		margin-top: 1rem;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.approval-section {
		background: var(--marketing-section);
	}
	.review-shot {
		margin: 0 0 3rem;
	}
	.review-shot :global(img) {
		display: block;
		width: 100%;
		height: auto;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
	}
	.review-shot figcaption {
		margin-top: 0.75rem;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.flow {
		margin: 0;
	}
	.flow-steps {
		display: grid;
		gap: 1.5rem;
		counter-reset: none;
		list-style: none;
		padding: 0;
	}
	.flow-step {
		position: relative;
		display: grid;
		align-content: start;
		gap: 0.375rem;
		padding: 1.25rem;
		border-radius: 1rem;
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.flow-step span:not(.step-number) {
		font-size: 0.875rem;
		line-height: 1.5;
	}
	/* Connector between steps: a dotted arrow, drawn below on mobile and beside on desktop. */
	.flow-step:not(:last-child)::after {
		position: absolute;
		left: 50%;
		bottom: -1.375rem;
		width: 2px;
		height: 1.25rem;
		background-image: linear-gradient(currentColor 50%, transparent 50%);
		background-size: 2px 4px;
		color: var(--muted-foreground);
		content: '';
	}
	.step-number {
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		border: 1.5px solid currentColor;
		border-radius: 999px;
		font-size: 0.8125rem;
		font-weight: 600;
	}
	.flow-branch {
		gap: 0.75rem;
		padding: 0;
		background: none;
		color: inherit;
	}
	.branch-title {
		display: flex;
		align-items: center;
		gap: 0.625rem;
	}
	.branch-title .step-number {
		margin: 0;
	}
	.branch {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: 0.25rem 0.5rem;
		padding: 1rem 1.25rem;
		border-radius: 1rem;
	}
	.branch span {
		grid-column: 1 / -1;
	}
	.branch.approved {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.branch.changes {
		background: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.flow figcaption {
		margin-top: 1.5rem;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.role-grid {
		display: grid;
		gap: 1rem;
	}
	.role-list {
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
	}
	.role-list h3,
	.release-grid h3 {
		font-weight: 600;
	}
	.role-list ul {
		display: grid;
		gap: 0.75rem;
		margin-top: 1rem;
		font-size: 0.9375rem;
	}
	.role-list li {
		display: flex;
		gap: 0.625rem;
		align-items: baseline;
	}
	.role-list li :global(svg) {
		flex-shrink: 0;
		transform: translateY(0.125rem);
	}
	.role-list.cannot li {
		color: var(--muted-foreground);
	}
	.release-grid {
		display: grid;
		gap: 1rem;
		margin-top: 1rem;
	}
	.release-grid article {
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
		background: var(--card, var(--background));
	}
	.release-grid p {
		margin-top: 0.5rem;
		font-size: 0.875rem;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.math-table-wrap {
		overflow-x: auto;
	}
	.math-table {
		width: 100%;
		min-width: 32rem;
		border-collapse: collapse;
		font-size: 0.9375rem;
		text-align: left;
	}
	.math-table th,
	.math-table td {
		padding: 1rem 0.75rem;
		border-bottom: 1px solid var(--border);
	}
	.math-table thead th {
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--muted-foreground);
	}
	.math-table tbody th {
		font-weight: 600;
	}
	.math-table tr.highlight {
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.self-host {
		display: grid;
		gap: 1rem;
		padding-block: 3rem;
		border-block: 1px solid var(--border);
	}
	.self-host h2,
	.faq-grid h2 {
		font-size: clamp(1.5rem, 2.5vw, 2rem);
		font-weight: 600;
		letter-spacing: -0.025em;
		line-height: 1.2;
	}
	.self-host p {
		max-width: 60ch;
		line-height: 1.7;
		color: var(--muted-foreground);
	}
	.faq-grid {
		display: grid;
		gap: 2rem;
	}
	.faq-list {
		border-top: 1px solid var(--border);
	}
	.faq-list details {
		border-bottom: 1px solid var(--border);
	}
	.faq-list summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 1rem;
		min-height: 3.75rem;
		padding-block: 1rem;
		cursor: pointer;
		font-weight: 550;
		list-style: none;
	}
	.faq-list summary span {
		transition: transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.faq-list details[open] summary span {
		transform: rotate(45deg);
	}
	.faq-list p {
		max-width: 65ch;
		padding-bottom: 1.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		line-height: 1.7;
	}
	@media (min-width: 48rem) {
		.workspace-diagram {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.role-grid,
		.release-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
		.faq-grid {
			grid-template-columns: 1fr 1.6fr;
			gap: 4rem;
		}
	}
	@media (min-width: 64rem) {
		.flow-steps {
			grid-template-columns: repeat(4, minmax(0, 1fr));
			gap: 2rem;
		}
		.flow-step:not(:last-child)::after {
			top: 50%;
			left: auto;
			right: -1.75rem;
			bottom: auto;
			width: 1.5rem;
			height: 2px;
			background-image: linear-gradient(90deg, currentColor 50%, transparent 50%);
			background-size: 4px 2px;
		}
		.release-grid {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
</style>
