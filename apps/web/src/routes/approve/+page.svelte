<!--
	The page behind a review link. Its reader has no account: they see the versions that
	were sent, answer each one, and leave. Nothing here calls the signed-in API.
-->
<script lang="ts">
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import { workspaceInitials } from '#lib/workspace-initials.ts';
	import { onMount, tick } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { fly, fade } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import * as Avatar from '@openpost/ui/components/avatar';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import DitherField from '#lib/components/dither/dither-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import AnswerBar from './answer-bar.svelte';
	import ApprovePost from './approve-post.svelte';
	import {
		answerLink,
		forgetLink,
		keepLink,
		openLink,
		outgoingTime,
		postLabel,
		rememberedName,
		rememberName,
		takeLink,
		versionKey,
		type LinkAnswer,
		type LinkItem,
		type LinkPage,
		type LinkTab
	} from './review-link.ts';

	let tab: LinkTab | undefined;
	let page = $state.raw<LinkPage>();
	let loadError = $state('');
	let answerError = $state('');
	let busy = $state(false);
	let name = $state('');
	let notes = $state<Record<string, string>>({});
	/** Versions this reader has had on screen, which is what approving them all requires. */
	const seen = new SvelteSet<string>();
	let changed = $state('');
	let view = $state<'post' | 'overview' | 'done'>('post');
	let postID = $state('');
	let direction = $state(1);
	let heading = $state<HTMLElement | null>(null);

	const items = $derived(page?.items ?? []);
	const index = $derived(
		Math.max(
			0,
			items.findIndex((item) => item.post_id === postID)
		)
	);
	const current = $derived(items[index]);
	const pending = $derived(items.filter((item) => item.state === 'pending'));
	const allSeen = $derived(pending.every((item) => seen.has(versionKey(item))));
	const workspace = $derived(page?.workspace?.name ?? '');
	const slide = $derived.by(() => {
		if (prefersReducedMotion.current) return { x: 0, duration: 0 };
		const forward = document.documentElement.dir === 'rtl' ? -1 : 1;
		return { x: 28 * direction * forward, duration: 220, easing: cubicOut };
	});

	$effect(() => {
		if (view === 'post' && current?.post) seen.add(versionKey(current));
	});

	onMount(() => {
		tab = takeLink();
		notes = tab?.notes ?? {};
		name = rememberedName();
		if (tab) void load();
		else page = { status: 'unavailable', items: [] };
	});

	async function load() {
		if (!tab) return;
		loadError = '';
		const first = !page;
		try {
			const next = await openLink(tab.token);
			page = next;
			if (next.status !== 'open') {
				// A finished link still says so after a reload. The others have nothing to keep.
				if (next.status !== 'finished') forgetLink();
				return;
			}
			if (!first) return;
			const waiting = next.items.find((item) => item.state === 'pending');
			postID = (waiting ?? next.items[0])?.post_id ?? '';
			if (!waiting) view = 'overview';
		} catch (cause) {
			// A page that is already open stays readable; answering will say what is wrong.
			if (first) loadError = toUserMessage(cause, m.approve_load_failed());
		}
	}

	// Coming back to the tab is when a new version is most likely to be waiting.
	function refresh() {
		if (document.visibilityState === 'visible' && !busy && page?.status === 'open') void load();
	}
	function openNewLink() {
		if (location.hash.startsWith('#link=')) location.reload();
	}
	function saveNote() {
		if (!tab) return;
		tab.notes = { ...notes };
		keepLink(tab);
	}

	async function show(next: typeof view, id = postID) {
		direction =
			next === 'overview' || items.findIndex((item) => item.post_id === id) > index ? 1 : -1;
		answerError = '';
		if (id !== postID) changed = '';
		postID = id;
		view = next;
		window.scrollTo({ top: 0 });
		await tick();
		heading?.focus({ preventScroll: true });
	}
	function step(by: 1 | -1) {
		const next = items[index + by];
		void (next ? show('post', next.post_id) : show('overview'));
	}

	async function answer(decision: LinkAnswer, targets: LinkItem[]) {
		if (busy || !tab || targets.length === 0) return;
		busy = true;
		answerError = '';
		changed = '';
		rememberName(name);
		try {
			const feedback = decision === 'approved' ? '' : (notes[targets[0].post_id] ?? '').trim();
			const outcomes = await answerLink(tab.token, name, decision, feedback, targets);
			if (!outcomes) {
				await load();
				return;
			}
			const refused = targets.find(
				(item) => !['recorded', 'already_decided'].includes(outcomes.get(item.review_id) ?? '')
			);
			const left = pending.filter((item) => !outcomes.has(item.review_id));
			if (decision === 'changes_requested' && !refused) {
				delete notes[targets[0].post_id];
				saveNote();
			}
			if (!refused && left.length === 0) {
				await show('done');
				void load();
				return;
			}
			await load();
			if (refused) {
				await show('post', refused.post_id);
				changed = refused.post_id;
				return;
			}
			// The next unanswered post, looking ahead first.
			const ahead = items.slice(index + 1).find((item) => item.state === 'pending');
			void (ahead ? show('post', ahead.post_id) : show('overview'));
		} catch (cause) {
			answerError = toUserMessage(cause, m.approve_failed());
		} finally {
			busy = false;
		}
	}

	function stateLabel(item: LinkItem) {
		if (item.state === 'approved') return m.engagement_review_approved();
		if (item.state === 'changes_requested') return m.review_asked_change();
		return item.state === 'updating' ? m.approve_state_updating() : m.approve_unanswered();
	}
	function ended(status: LinkPage['status']) {
		if (status === 'stopped') return m.approve_ended_stopped();
		if (status === 'expired') return m.approve_ended_expired();
		return status === 'finished' ? m.approve_ended_finished() : m.accounts_links_invalid();
	}
</script>

<svelte:window onhashchange={openNewLink} onfocus={refresh} />
<svelte:document onvisibilitychange={refresh} />
<svelte:head>
	<title>{m.approve_page_title()} · {m.common_openpost()}</title>
	<meta name="robots" content="noindex,nofollow" />
	<meta name="referrer" content="no-referrer" />
</svelte:head>

{#snippet answered(item: LinkItem)}
	<div class="flex min-h-11 min-w-0 items-start gap-2.5 py-2 text-sm" role="status">
		<ThemeIcon
			role={item.state === 'approved' ? 'check' : 'edit'}
			class={['mt-0.5 size-4 shrink-0', item.state === 'approved' && 'text-primary']}
		/>
		<div class="grid min-w-0 gap-1 wrap-anywhere">
			<p class="font-medium">{stateLabel(item)}</p>
			{#if item.feedback}
				<p dir="auto" class="max-h-24 overflow-y-auto whitespace-pre-wrap text-muted-foreground">
					{item.feedback}
				</p>
			{/if}
		</div>
	</div>
{/snippet}

{#if view === 'done'}
	<main class="relative grid min-h-dvh place-items-center overflow-hidden px-6 text-center">
		<div class="grid justify-items-center gap-6" in:fade={{ duration: slide.duration }}>
			<div class="relative grid h-20 w-60 place-items-center text-primary">
				<div class="absolute inset-0 [&>svg]:size-full"><DitherField /></div>
				<ThemeIcon role="check" class="relative size-8 text-foreground" />
			</div>
			<h1
				bind:this={heading}
				tabindex="-1"
				class="max-w-sm text-xl font-medium text-balance wrap-anywhere outline-none"
				role="status"
			>
				{m.review_done_named({ name: workspace })}
			</h1>
		</div>
	</main>
{:else if loadError}
	<StandaloneShell title={m.approve_page_title()}>
		<div class="grid gap-4">
			<InlineNotice tone="error" message={loadError} />
			<Button variant="focal" onclick={() => void load()}>{m.common_retry()}</Button>
		</div>
	</StandaloneShell>
{:else if !page}
	<StandaloneShell title={m.approve_page_title()} loading loadingLabel={m.common_loading()} />
{:else if page.status !== 'open' || !current}
	<StandaloneShell title={m.approve_ended_title()} description={ended(page.status)} />
{:else}
	<div class="@container mx-auto flex min-h-dvh w-full max-w-5xl flex-col">
		<header class="flex min-w-0 items-center gap-3 px-4 pt-6 pb-4 sm:px-6 sm:pt-10">
			<Avatar.Root size="lg" class="rounded-md after:rounded-md">
				{#if page.workspace?.avatar_url}
					<Avatar.Image src={page.workspace.avatar_url} alt="" class="rounded-md" />
				{/if}
				<Avatar.Fallback class="rounded-md">{workspaceInitials(workspace)}</Avatar.Fallback>
			</Avatar.Root>
			<h1 class="min-w-0 flex-1 text-lg/6 font-semibold text-pretty wrap-anywhere">
				{m.approve_title({ workspace })}
			</h1>
		</header>

		<main class="min-w-0 flex-1 px-4 pt-2 pb-10 sm:px-6">
			{#key `${view}:${view === 'post' ? versionKey(current) : ''}`}
				<div in:fly={slide}>
					{#if view === 'overview'}
						<h2 bind:this={heading} tabindex="-1" class="text-base font-medium outline-none">
							{m.common_all_posts()}
						</h2>
						<ItemList class="mt-3">
							{#each items as item (item.post_id)}
								<ItemRow
									class="transition-colors duration-[160ms] ease-out motion-reduce:transition-none"
									onclick={() => void show('post', item.post_id)}
								>
									{#snippet title()}
										<span
											class="flex min-w-0 flex-1 flex-col gap-x-4 gap-y-0.5 @xl:flex-row @xl:items-center"
										>
											<span class="grid min-w-0 gap-0.5 @xl:flex-1">
												<bdi class="line-clamp-2 text-ui-start wrap-anywhere" dir="auto">
													{postLabel(item) || m.approve_state_updating()}
												</bdi>
												<span
													class="flex flex-wrap items-center gap-x-2 text-xs font-normal text-muted-foreground tabular-nums"
												>
													{#each item.post?.renditions ?? [] as rendition (rendition.id)}
														<PlatformIcon platform={rendition.platform} class="size-3.5" />
													{/each}
													{#if item.post}{outgoingTime(item.post.scheduled_at, 'short')}{/if}
												</span>
											</span>
											{#if item.post}
												<span
													class={[
														'text-xs font-normal wrap-anywhere',
														item.state === 'approved' ? 'text-primary' : 'text-muted-foreground'
													]}>{stateLabel(item)}</span
												>
											{/if}
										</span>
									{/snippet}
									{#snippet trailing()}
										<ThemeIcon role="chevron-right" class="size-4" />
									{/snippet}
								</ItemRow>
							{/each}
						</ItemList>
					{:else}
						<ApprovePost
							item={current}
							{workspace}
							changed={changed === current.post_id}
							bind:heading
						/>
					{/if}
				</div>
			{/key}
		</main>

		<footer
			class="sticky bottom-0 z-10 border-t bg-background px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
		>
			<div class="mx-auto grid w-full max-w-lg gap-3">
				{#if items.length > 1 && view === 'post'}
					<nav class="flex items-center justify-between" aria-label={m.common_all_posts()}>
						<Button
							variant="ghost"
							size="icon"
							aria-label={m.common_previous()}
							disabled={index === 0}
							onclick={() => step(-1)}><ThemeIcon role="chevron-left" class="size-4" /></Button
						>
						<Button
							variant="ghost"
							class="text-muted-foreground tabular-nums"
							onclick={() => void show('overview')}
							>{m.approve_position({ current: index + 1, total: items.length })}</Button
						>
						<Button variant="ghost" size="icon" aria-label={m.common_next()} onclick={() => step(1)}
							><ThemeIcon role="chevron-right" class="size-4" /></Button
						>
					</nav>
				{/if}
				{#if view === 'overview'}
					{#if pending.length && !allSeen}
						<p class="text-center text-sm text-muted-foreground">{m.approve_see_all_first()}</p>
					{:else if pending.length}
						<AnswerBar
							{workspace}
							bind:name
							approveLabel={pending.length > 1 ? m.review_approve_all() : undefined}
							canAsk={false}
							{busy}
							error={answerError}
							onAnswer={(decision) => void answer(decision, pending)}
						/>
					{:else}
						<p class="text-center text-sm text-muted-foreground">
							{m.review_done_named({ name: workspace })}
						</p>
					{/if}
				{:else if current.state === 'pending'}
					{#key versionKey(current)}
						<AnswerBar
							{workspace}
							bind:name
							bind:note={
								() => notes[current.post_id] ?? '',
								(value) => {
									notes[current.post_id] = value ?? '';
									saveNote();
								}
							}
							{busy}
							error={answerError}
							onAnswer={(decision) => void answer(decision, [current])}
						/>
					{/key}
				{:else if current.state !== 'updating'}
					{@render answered(current)}
				{/if}
			</div>
		</footer>
	</div>
{/if}
