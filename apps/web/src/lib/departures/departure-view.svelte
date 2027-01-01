<!-- A post leaving for its networks: the post itself, and a line to each of them. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { onMount, untrack, type Snippet } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { fly } from 'svelte/transition';
	import { cssColor, ditherMaskStyle, styleString } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { goto } from '$app/navigation';
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { mediaThumbSizeForCSS } from '#lib/media-thumbnail.ts';
	import PublicationReviewPreview from '#lib/components/publication-review-preview.svelte';
	import PostPicture from '#lib/components/post-picture.svelte';
	import OpenNetworkButton from '#lib/components/open-network-button.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { deliveryRecoveryAction } from '#lib/delivery-presentation.ts';
	import { launchPlane } from '#lib/launch-plane.ts';
	import { networkColor } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { publicationPreviewText } from '#lib/publication-preview.ts';
	import { publicationCalendarOccurrence } from '#lib/publication-calendar.ts';
	import {
		destinationUrl,
		firstCommentProblem,
		type Destination
	} from '#lib/publications/destination-state.ts';
	import {
		awaitsConfirmation,
		failureFix,
		failureRetryAt,
		opensNetwork
	} from '#lib/publications/failure-fix.ts';
	import { refusedPartMessages } from '#lib/publications/refused-parts.ts';
	import { duplicatePublicationAsDraft } from '#lib/publications/post-actions.ts';
	import { retryDestinations } from '#lib/publications/post-retry.ts';
	import { momentLabel, timeUntil } from '#lib/moment-label.ts';
	import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import {
		departurePhase,
		followInterval,
		laneMedia,
		laneStage,
		type LaneStage
	} from './departure.ts';
	import { departureHeading } from './departure-heading.ts';
	import { departureQueryOptions, departures } from './departures.svelte.ts';

	type Publication = components['schemas']['PublicationResponse'];

	interface Props {
		publicationID: string;
		workspaceId: string;
		accounts: SocialAccount[];
		timeZone: string;
		canEdit: boolean;
		/** What the page already knows, shown until the first answer arrives. */
		initial?: Publication;
		/** The page's own title says how it is going. */
		titled?: boolean;
		/** The first post this workspace sends. */
		first?: boolean;
		/** What else is worth doing once it is out. */
		next?: Snippet;
		children?: Snippet;
	}

	let {
		publicationID,
		workspaceId,
		accounts,
		timeZone,
		canEdit,
		initial,
		titled = false,
		first = false,
		next,
		children
	}: Props = $props();

	const query = createQuery(() => {
		const options = departureQueryOptions(workspaceId, publicationID);
		return {
			...options,
			// The cached answer can still be the draft it was a moment ago.
			refetchOnMount: 'always' as const,
			refetchInterval: ({ state }: { state: { data?: Publication } }) =>
				state.data && state.data.status !== 'draft' ? followInterval(state.data, Date.now()) : 1_500
		};
	});
	const publication = $derived(
		query.data?.id === publicationID
			? query.data
			: initial?.id === publicationID
				? initial
				: undefined
	);
	const destinations = $derived(publication?.renditions ?? []);

	let now = $state(Date.now());
	onMount(() => {
		const clock = setInterval(() => (now = Date.now()), 5_000);
		return () => clearInterval(clock);
	});
	$effect(() => {
		const id = publicationID;
		const hide = untrack(() => departures.show(id));
		let live = false;
		$effect(() => {
			live = publication?.id === id && phase === 'live';
		});
		return () => {
			hide();
			// Good news that was read here is not repeated in the shell.
			if (live) departures.forget(id);
		};
	});

	const phase = $derived.by(() => {
		if (!publication) return 'going';
		const phase = departurePhase(publication, Math.max(now, query.dataUpdatedAt));
		return phase === 'idle' ? 'going' : phase;
	});
	const settled = $derived(phase !== 'going');
	const heading = $derived(
		publication
			? departureHeading(publication, Math.max(now, query.dataUpdatedAt))
			: m.posts_going_out()
	);

	const departure = $derived.by(() => {
		void publicationID;
		return { opened: Date.now(), copyKey: crypto.randomUUID() };
	});
	const slow = $derived(!settled && now - departure.opened > 45_000);

	const accountsById = $derived(new Map(accounts.map((item) => [item.id, item])));
	const label = (destination: Destination) => {
		const account = accountsById.get(destination.social_account_id);
		return (
			formatSocialAccountName(account?.account_username, destination.platform, account?.alias) ||
			destination.account?.display_name ||
			getPlatformName(destination.platform)
		);
	};
	const avatar = (destination: Destination) =>
		accountsById.get(destination.social_account_id)?.account_avatar_url ||
		destination.account?.avatar_url ||
		'';
	function stageLabel(stage: LaneStage, destination: Destination): string {
		switch (stage) {
			case 'uploading': {
				const media = laneMedia(destination);
				if (media.some((item) => item.mime_type.startsWith('video/')))
					return m.departure_uploading_video();
				return media.length > 1
					? m.departure_uploading_pictures()
					: m.departure_uploading_picture();
			}
			case 'posting':
				return m.departure_posting();
			case 'accepted':
				return m.publication_delivery_processing();
			case 'yours':
				return m.publication_delivery_awaiting_user();
			case 'live':
				return m.publication_delivery_live();
			case 'retrying':
				return m.posts_will_retry();
			case 'failed':
				return m.common_needs_attention();
			default:
				return m.common_waiting();
		}
	}
	const texture = (destination: Destination, level: number) =>
		styleString({
			'background-color': cssColor(networkColor(destination.platform)),
			...ditherMaskStyle(level)
		});

	// The card shows one network's version. It changes only when someone asks for another.
	let picked = $state('');
	const shown = $derived(destinations.find((item) => item.id === picked) ?? destinations[0]);

	let card = $state<HTMLElement>();
	let watched = '';
	// One moment, only for a post that was seen leaving and is now live everywhere.
	$effect(() => {
		if (phase === 'going' && publication) watched = publicationID;
		else if (phase === 'live' && watched === publicationID) {
			watched = '';
			untrack(() => {
				soundPreferences.play('success');
				if (document.visibilityState === 'visible') launchPlane(card?.getBoundingClientRect());
			});
		}
	});

	const retrying = new SvelteSet<string>();
	async function retry(destination: Destination) {
		if (!publication || retrying.has(destination.id)) return;
		retrying.add(destination.id);
		await retryDestinations(publication, [destination]).finally(() =>
			retrying.delete(destination.id)
		);
	}
	let correcting = $state(false);
	async function correct() {
		if (!publication || correcting) return;
		correcting = true;
		try {
			const id = publication.id;
			const outcome = await duplicatePublicationAsDraft(publication, {
				idempotencyKey: departure.copyKey,
				isCurrent: () => id === publicationID,
				failureMessage: m.publication_edit_retry_failed()
			});
			if (outcome.status === 'failed') showToast(outcome.message, 'error');
			if (outcome.status === 'created')
				await goto(resolveAppPath(`/publications/${encodeURIComponent(outcome.draft.id)}`));
		} finally {
			correcting = false;
		}
	}

	const links = $derived(
		destinations.flatMap((item) => {
			const url = destinationUrl(item);
			return url ? [{ name: getPlatformName(item.platform), url }] : [];
		})
	);
	async function copyLinks() {
		try {
			await writeClipboardText(
				links.length === 1
					? links[0].url
					: links.map(({ name, url }) => `${name}: ${url}`).join('\n')
			);
			showToast(m.departure_links_copied(), 'success');
		} catch {
			showToast(m.departure_links_copy_failed(), 'error');
		}
	}

	const arrive = () => ({ y: reducedMotion() ? 0 : 6, duration: reducedMotion() ? 0 : 240 });
	// The button that was pressed is gone, so the focus moves to what happens now.
	const focus = (node: HTMLElement) => node.focus({ preventScroll: true });
</script>

{#snippet fix(destination: Destination, name: string)}
	{@const kind = failureFix(destination, now)}
	{#if kind === 'reconnect'}
		<Button
			variant="outline"
			size="sm"
			class="pointer-coarse:h-11"
			href={resolveAppPath(
				`/settings?tab=accounts&account_id=${encodeURIComponent(destination.social_account_id)}`
			)}
			aria-label={`${m.common_reconnect_account()}: ${name}`}
		>
			{m.common_reconnect_account()}
		</Button>
	{:else if kind === 'edit'}
		<!-- The corrected copy takes every refused network, so it waits for the others. -->
		<Button
			variant="outline"
			size="sm"
			class="pointer-coarse:h-11"
			disabled={correcting || !settled}
			onclick={correct}
			aria-label={`${m.publication_delivery_edit_retry()}: ${name}`}
		>
			{m.publication_delivery_edit_retry()}
		</Button>
	{:else if kind === 'retry'}
		<Button
			variant="outline"
			size="sm"
			class="pointer-coarse:h-11"
			disabled={retrying.has(destination.id)}
			onclick={() => retry(destination)}
			aria-label={`${m.publication_delivery_retry()}: ${name}`}
		>
			{m.publication_delivery_retry()}
		</Button>
	{/if}
{/snippet}

<section class="departure" data-testid="departure-view" data-phase={phase}>
	{#if !titled}
		<h2 class="title" tabindex="-1" {@attach focus}>{heading}</h2>
	{/if}
	<p class="sr-only" role="status">{heading}</p>
	{#if first && phase === 'live'}
		<p class="first text-sm text-muted-foreground" in:fly={arrive()}>{m.departure_first_post()}</p>
	{/if}

	<div class="stage">
		<div class="card" bind:this={card}>
			{#if publication && shown}
				<div class="full">
					<PublicationReviewPreview
						{publication}
						{accounts}
						only={shown.id}
						time={momentLabel(
							publicationCalendarOccurrence(publication) ?? publication.created_at,
							timeZone,
							now
						)}
					/>
				</div>
				<div class="brief">
					<PostPicture {publication} class="size-14" />
					<p class="line-clamp-3 min-w-0 text-sm [overflow-wrap:anywhere]" dir="auto">
						{publicationPreviewText(publication)}
					</p>
				</div>
			{/if}
		</div>

		<ul class="lanes" style:--ease={EASE_OUT}>
			{#each destinations as destination, index (destination.id)}
				{@const stage = laneStage(destination, Math.max(now, query.dataUpdatedAt))}
				{@const name = label(destination)}
				{@const url = externalHref(destinationUrl(destination))}
				{@const media = laneMedia(destination)[0]}
				{@const retryAt = failureRetryAt(destination, now)}
				{@const commentProblem = firstCommentProblem(destination)}
				<li data-stage={stage} style:--order={index}>
					<span class="lane" aria-hidden="true">
						<span class="fill sent" style={texture(destination, 0.3)}></span>
						<span class="fill done" style={texture(destination, 0.85)}></span>
						<span class="band" style={texture(destination, 0.6)}></span>
					</span>
					<SocialAccountAvatar
						{name}
						platform={destination.platform}
						avatarUrl={avatar(destination)}
						class="shrink-0"
					/>
					<div class="who min-w-0 flex-1">
						{#if destinations.length > 1}
							<button
								type="button"
								class="pick"
								aria-pressed={destination.id === shown?.id}
								aria-label={m.departure_show_version({ name })}
								onclick={() => (picked = destination.id)}
							>
								<bdi>{name}</bdi>
							</button>
						{:else}
							<p class="truncate text-sm font-medium"><bdi>{name}</bdi></p>
						{/if}
						<p
							class={[
								'text-sm text-muted-foreground',
								stage === 'live' && 'text-success-foreground!',
								stage === 'failed' && 'text-destructive!',
								stage === 'retrying' && 'text-warning-foreground!'
							]}
						>
							<span class="text-muted-foreground">{getPlatformName(destination.platform)} ·</span>
							{stageLabel(stage, destination)}
						</p>
						{#if commentProblem}
							<p class="text-sm [overflow-wrap:anywhere]">
								{m.publishing_setting_first_comment()}: {commentProblem}
							</p>
						{/if}
						{#each refusedPartMessages(destination) as message (message)}
							<p class="mt-1 text-sm [overflow-wrap:anywhere]">{message}</p>
						{/each}
						{#if stage === 'failed' || stage === 'retrying'}
							{@const recovery = deliveryRecoveryAction(destination.delivery, destination.status)}
							<div class="mt-1.5 space-y-2.5" in:fly={arrive()}>
								<p class="text-sm [overflow-wrap:anywhere]">
									{destination.error_message ||
										destination.delivery?.terminal_reason ||
										m.activity_unknown_failure()}
									{#if retryAt}
										<span class="text-muted-foreground">
											{m.posts_next_try({
												time: momentLabel(retryAt, timeZone, now),
												when: timeUntil(retryAt, now)
											})}
										</span>
									{:else if recovery === 'manual_resolution' && !destination.error_message}
										<span class="text-muted-foreground">
											{m.publication_delivery_manual_resolution_help()}
										</span>
									{:else if recovery === 'reconcile'}
										<span class="text-muted-foreground">{m.publication_delivery_reconcile()}</span>
									{/if}
								</p>
								{#if stage === 'failed'}
									<div class="flex flex-wrap gap-2 empty:hidden">
										{#if canEdit}{@render fix(destination, name)}{/if}
										{#if opensNetwork(destination, now)}
											<OpenNetworkButton {destination} {name} class="pointer-coarse:h-11" />
										{/if}
									</div>
								{/if}
							</div>
						{:else if awaitsConfirmation(destination)}
							<div class="mt-1.5 space-y-2.5" in:fly={arrive()}>
								{#if destination.error_message}
									<p class="text-sm [overflow-wrap:anywhere]">{destination.error_message}</p>
								{/if}
								<OpenNetworkButton {destination} {name} class="pointer-coarse:h-11" />
							</div>
						{/if}
					</div>
					{#if stage === 'live'}
						<div class="flex shrink-0 items-center gap-3" in:fly={arrive()}>
							{#if media?.mime_type.startsWith('image/')}
								<span
									class="picture size-11 overflow-hidden rounded-md bg-muted/60"
									aria-hidden="true"
								>
									<MediaPreviewImage
										mediaId={media.id}
										alt=""
										thumbnailSize={mediaThumbSizeForCSS(44)}
										class="size-full object-cover"
									/>
								</span>
							{/if}
							{#if url}
								<Button
									href={url}
									target="_blank"
									rel="noreferrer"
									variant="outline"
									size="sm"
									class="pointer-coarse:h-11"
									aria-label={`${m.publication_view_on_platform({ platform: getPlatformName(destination.platform) })}: ${name}`}
								>
									{m.video_editor_export_open()}
									<ThemeIcon role="external-link" class="size-3.5" />
								</Button>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	</div>

	{#if slow}
		<p class="text-sm text-muted-foreground" role="status">{m.departure_slow()}</p>
	{/if}
	{@render children?.()}
	{#if settled}
		<div class="next" in:fly={arrive()}>
			{@render next?.()}
			{#if links.length}
				<Button variant="outline" class="pointer-coarse:h-11" onclick={copyLinks}>
					<ThemeIcon role="copy" class="size-4" />
					{links.length === 1 ? m.common_copy_link() : m.departure_copy_links()}
				</Button>
			{/if}
		</div>
	{/if}
</section>

<style>
	.departure {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1.5rem;
		width: 100%;
		max-width: 58rem;
		margin-inline: auto;
		container-type: inline-size;
	}
	.title {
		font-size: 1.375rem;
		font-weight: 600;
		line-height: 1.3;
		text-wrap: balance;
		font-variant-numeric: tabular-nums;
		outline: none;
	}
	.stage {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
	}
	.full {
		display: none;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
	}
	/* Settings were decided before it left. Here only the post matters. */
	.full :global(dl) {
		display: none;
	}
	.brief {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
		padding: 0.75rem;
	}
	.card {
		position: relative;
		z-index: 1;
		min-width: 0;
		animation: arrive 280ms var(--ease, ease-out) backwards;
	}
	.lanes {
		--lane: 1.75rem;
		position: relative;
		margin-inline-start: 1.25rem;
		padding-block-start: 0.5rem;
	}
	li {
		position: relative;
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		min-height: 4.25rem;
		padding-block: 0.75rem;
		padding-inline-start: calc(var(--lane) + 0.5rem);
		animation: arrive 280ms var(--ease) backwards;
		animation-delay: calc(min(var(--order), 6) * 40ms + 60ms);
	}
	/* The stem every line leaves from. It ends at the last network. */
	li::before {
		content: '';
		position: absolute;
		inset-block: -0.5rem 0;
		inset-inline-start: 0;
		width: 1px;
		background: var(--border);
	}
	li:last-child::before {
		inset-block-end: auto;
		height: 2.25rem;
	}
	.lane {
		position: absolute;
		inset-inline-start: 0;
		inset-block-start: 1.5rem;
		width: var(--lane);
		height: 8px;
		overflow: hidden;
		background: linear-gradient(var(--border), var(--border)) 0 50% / 100% 1px no-repeat;
	}
	:global([dir='rtl']) .lane {
		transform: scaleX(-1);
	}
	li:is([data-stage='waiting'], [data-stage='retrying']) .lane {
		background: repeating-linear-gradient(90deg, var(--border) 0 4px, transparent 4px 8px) 0 50% /
			100% 1px no-repeat;
	}
	li[data-stage='failed'] .lane {
		background: repeating-linear-gradient(90deg, var(--destructive) 0 4px, transparent 4px 8px) 0
			50% / 100% 1px no-repeat;
	}
	.fill,
	.band {
		position: absolute;
		inset: 0;
		transform: translateX(-101%);
		transition: transform 420ms var(--ease);
	}
	li[data-stage='accepted'] .sent,
	li[data-stage='yours'] .sent,
	li[data-stage='live'] .fill {
		transform: none;
	}
	.band {
		inset-inline-end: 60%;
		opacity: 0;
		transition: opacity 150ms;
	}
	li:is([data-stage='uploading'], [data-stage='posting'], [data-stage='accepted']) .band {
		opacity: 1;
		animation: travel 1.3s cubic-bezier(0.45, 0, 0.55, 1) infinite;
	}
	.pick {
		display: block;
		max-width: 100%;
		min-height: 0;
		overflow: clip;
		border-radius: 0.25rem;
		font-size: 0.875rem;
		font-weight: 500;
		line-height: 1.25rem;
		text-align: start;
		text-overflow: ellipsis;
		white-space: nowrap;
		outline: none;
	}
	/* The whole name and state can be pressed, without a taller line. */
	.who {
		position: relative;
	}
	.pick::after {
		content: '';
		position: absolute;
		inset: -0.25rem 0;
		height: 2.75rem;
	}
	.pick:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.next {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	@keyframes travel {
		from {
			transform: translateX(-110%);
		}
		to {
			transform: translateX(260%);
		}
	}
	@keyframes arrive {
		from {
			opacity: 0;
			transform: translateY(8px);
		}
	}
	/* On the narrowest screens the name needs the room more. */
	@container (max-width: 21rem) {
		.picture {
			display: none;
		}
	}
	@container (min-width: 44rem) {
		.stage {
			grid-template-columns: minmax(0, 22rem) minmax(0, 1fr);
			align-items: start;
		}
		.full {
			display: block;
		}
		.brief {
			display: none;
		}
		.lanes {
			--lane: clamp(3rem, 14cqi, 8rem);
			margin-inline-start: 0;
			padding-block-start: 0.5rem;
		}
		li::before {
			inset-block-start: 0;
		}
		li:first-child::before {
			inset-block-start: 1.75rem;
		}
		li:first-child:last-child::before {
			display: none;
		}
		li:last-child::before {
			height: 1.75rem;
		}
		li {
			padding-block: 0.75rem;
			min-height: 5rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.card,
		li {
			animation: none;
		}
		.fill {
			transition: none;
		}
		li:is([data-stage='uploading'], [data-stage='posting'], [data-stage='accepted']) .band {
			animation: none;
			transform: translateX(75%);
		}
	}
</style>
