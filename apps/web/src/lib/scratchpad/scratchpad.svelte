<script lang="ts">
	import { page } from '$app/state';
	import { auth } from '#lib/stores/auth.ts';
	import { readIdeateDraft } from '#lib/post-builder/ideate-storage.ts';
	import { tick, onMount, onDestroy, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workspaceAccountsQueryOptions,
		voiceProfilesQueryOptions
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import {
		discoverPublicationOpportunities,
		type PublicationOpportunity
	} from '#lib/post-builder/client.ts';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { createCollection } from './collection.svelte.ts';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { saveNote, linkDraft } from './client.ts';
	import { splitCapture } from './plan.ts';
	import Week from './week.svelte';
	import Item from './item.svelte';

	let { workspaceId }: { workspaceId: string } = $props();
	const collection = createCollection(() => workspaceId);
	const { title } = collection;
	const notes = $derived(collection.notes);
	const publicationTitles = $derived(collection.publicationTitles);
	const loadingCollection = $derived(collection.pending);
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	const destinations = $derived(
		[
			...new Set(
				(accounts.data ?? [])
					.map((account) => account.platform)
					.filter((platform) => platform !== 'devnull')
			)
		].slice(0, 32)
	);
	const profiles = createQuery(() => voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId));
	const config = createQuery(() => publicationBuilderConfigQuery());
	const available = $derived(config.data?.available === true);
	let selecting = $state<{ id: string; label: string; publication?: boolean }>();
	let capture = $state(''),
		search = $state(''),
		failure = $state('');
	// The component is keyed by both identities. Recover unfinished local text
	// only for its owner. Moving an older Ideas prompt into the workspace is explicit.
	const owner = untrack(() => `${$auth.user?.id ?? ''}:${workspaceId}`);
	type View = 'board' | 'gallery' | 'week';
	const selectedView = 'openpost:create:view:' + owner;
	let view = $state<View>('board');
	function chooseView(next: View) {
		view = next;
		selecting = undefined;
		try {
			localStorage.setItem(selectedView, next);
		} catch {
			/* View preferences are optional. */
		}
	}
	function plan(next: NonNullable<typeof selecting>) {
		chooseView('week');
		selecting = next;
	}
	const localKey = 'openpost:scratchpad:' + owner;
	let earlier = $state('');
	let asSource = $state(false);
	let author = $state('');
	try {
		const savedView = localStorage.getItem(selectedView);
		if (savedView === 'gallery' || savedView === 'week') view = savedView;
		capture = sessionStorage.getItem(localKey) ?? '';
		asSource = sessionStorage.getItem(localKey + ':source') === '1';
		author = sessionStorage.getItem(localKey + ':author') ?? '';
		const old = readIdeateDraft('openpost:ideate:' + owner + ':navigation');
		if (old && !old.buildId && !sessionStorage.getItem(localKey + ':imported'))
			earlier = old.idea.trim();
	} catch {
		/* Local recovery is optional. */
	}
	$effect(() => {
		const value = capture;
		try {
			if (asSource) sessionStorage.setItem(localKey + ':source', '1');
			else sessionStorage.removeItem(localKey + ':source');
			if (author) sessionStorage.setItem(localKey + ':author', author);
			else sessionStorage.removeItem(localKey + ':author');
			if (value) sessionStorage.setItem(localKey, value);
			else sessionStorage.removeItem(localKey);
		} catch {
			/* Keep capture available without browser storage. */
		}
	});
	let busy = $state(false),
		loading = $state(false);
	let files = $state<HTMLInputElement | null>(null);
	let opportunities = $state.raw<PublicationOpportunity[]>([]);
	const controller = new AbortController();
	onDestroy(() => controller.abort());
	const cards = $derived.by(() => {
		const q = search.trim().toLocaleLowerCase();
		const found = (text: string) => !q || text.toLocaleLowerCase().includes(q);
		const writing = notes
			.filter((n) =>
				found(
					[title(n), n.text, n.source_url, n.source_excerpt, n.source_author, n.planned_date].join(
						' '
					)
				)
			)
			.map((n) => ({ note: n, id: n.id, time: n.updated_at }));
		const drafts = collection.drafts
			.filter((p) => found(publicationTitles.get(p.id) ?? ''))
			.map((p) => ({ post: p, id: p.id, time: p.updated_at }));
		return [...writing, ...drafts]
			.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
			.map((row, order) => ({ ...row, order }));
	});
	const views = $derived([
		{ key: 'board', label: m.scratchpad_board(), icon: 'publications' },
		{ key: 'gallery', label: m.scratchpad_gallery(), icon: 'layout' },
		{ key: 'week', label: m.calendar_week_view(), icon: 'calendar' }
	] as const);
	const lanes = $derived(
		[
			{ id: 'ideas', title: m.common_ideas(), empty: m.scratchpad_empty_ideas() },
			{ id: 'inspiration', title: m.scratchpad_inspire(), empty: m.scratchpad_empty_links() },
			{ id: 'drafts', title: m.common_drafts(), empty: m.scratchpad_empty_drafts() }
		].map((lane) => ({
			...lane,
			items: cards.filter((row) => {
				if (
					'post' in row ||
					(row.note.publication_id
						? publicationTitles.has(row.note.publication_id)
						: row.note.draft_text)
				)
					return lane.id === 'drafts';
				return (
					lane.id === (row.note.source_url || row.note.source_excerpt ? 'inspiration' : 'ideas')
				);
			})
		}))
	);
	let focused = $state('');
	$effect(() => {
		const target = page.url.hash.slice(1);
		if (!target.startsWith('scratch-')) {
			focused = '';
			return;
		}
		if (loadingCollection || target === focused) return;
		search = '';
		focused = target;
		void tick().then(() => document.getElementById(target)?.focus());
	});
	async function add(
		text: string,
		file?: File,
		kind: 'capture' | 'import' | 'suggestion' = 'capture'
	) {
		if (busy || (!text.trim() && !file)) return;
		busy = true;
		failure = '';
		try {
			const media = file
				? await uploadMediaFile({ workspaceId, file, source: 'upload' })
				: undefined;
			if (controller.signal.aborted) return;
			const parsed = splitCapture(text);
			const reference = kind === 'capture' && asSource;
			await saveNote({
				workspace_id: workspaceId,
				...(reference
					? {
							source_url: parsed.source_url,
							text: '',
							source_author: author.trim(),
							source_excerpt: parsed.text
						}
					: parsed),
				media_ids: media ? [media.id] : []
			});
			if (controller.signal.aborted) return;
			if (kind === 'import') {
				earlier = '';
				try {
					sessionStorage.setItem(localKey + ':imported', '1');
				} catch {
					/* The note is already saved. */
				}
			} else if (kind === 'capture' && capture === text) {
				capture = '';
				asSource = false;
				author = '';
			} else if (kind === 'suggestion') {
				opportunities = [];
				rememberRun('');
			}
			search = '';
		} catch (cause) {
			failure = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
	const runKey = localKey + ':discovery';
	function rememberRun(id: string) {
		try {
			if (id) localStorage.setItem(runKey, id);
			else localStorage.removeItem(runKey);
		} catch {
			/* The active run can still finish here. */
		}
	}
	onMount(() => {
		try {
			const id = localStorage.getItem(runKey);
			if (id) void brainstorm(id);
		} catch {
			/* The browser may block persistent storage. */
		}
	});
	async function brainstorm(id?: string) {
		if (loading) return;
		loading = true;
		failure = '';
		opportunities = [];
		try {
			const res = await discoverPublicationOpportunities(
				{
					workspace_id: workspaceId,
					focus: Array.from(splitCapture(capture).text).slice(0, 1000).join('') || undefined,
					// Discovery needs a destination even before any accounts are connected.
					platforms: destinations.length ? destinations : ['linkedin'],
					limit: 4
				},
				controller.signal,
				{ id, remember: rememberRun }
			);
			opportunities = res.opportunities;
			if (!opportunities.length) {
				rememberRun('');
				failure = m.ideate_no_ideas();
			}
		} catch (cause) {
			if (!controller.signal.aborted) {
				rememberRun('');
				failure = toUserMessage(cause, m.compose_ai_build_failed());
			}
		} finally {
			loading = false;
		}
	}
	function builder() {
		if (
			ideate.entry?.workspaceId === workspaceId &&
			!ideate.entry.apply &&
			ideate.status !== 'idle'
		)
			ideate.show();
		else ideate.show({ workspaceId, contextKey: 'navigation' });
	}
</script>

<div class="grid w-full min-w-0 gap-4">
	<form
		class="grid min-w-0 gap-1 rounded-xl border bg-card px-3 py-2 focus-within:border-ring/60"
		onsubmit={(e) => {
			e.preventDefault();
			void add(capture);
		}}
	>
		<Textarea
			bind:value={capture}
			aria-label={m.scratchpad_capture()}
			rows={1}
			maxlength={50000}
			disabled={busy}
			class="field-sizing-content min-h-11 resize-none border-0 bg-transparent px-1 text-base shadow-none focus-visible:ring-0"
			placeholder={asSource ? m.scratchpad_inspiration_hint() : m.scratchpad_placeholder()}
			onkeydown={(e) => {
				if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
					e.preventDefault();
					void add(capture);
				}
			}}
			onpaste={(e) => {
				const file = e.clipboardData?.files[0];
				if (file) {
					e.preventDefault();
					void add(capture, file);
				}
			}}
		/>
		{#if asSource}
			<Input
				type="text"
				bind:value={author}
				maxlength={500}
				placeholder={m.scratchpad_author()}
				aria-label={m.scratchpad_author()}
				disabled={busy}
			/>
			<p class="px-1 text-xs text-muted-foreground">{m.scratchpad_source_only()}</p>
		{/if}
		<div class="flex flex-wrap items-center gap-1">
			<Input
				class="hidden"
				aria-label={m.scratchpad_attach()}
				type="file"
				accept="image/*,video/*"
				bind:ref={files}
				onchange={() => {
					if (!files) return;
					const file = files.files?.[0];
					files.value = '';
					if (file) void add(capture, file);
				}}
			/>
			<Button
				type="button"
				size="icon-sm"
				variant="ghost"
				aria-label={m.scratchpad_attach()}
				disabled={busy}
				onclick={() => files?.click()}><ThemeIcon role="image-add" class="size-4" /></Button
			>
			<Button
				type="button"
				size="icon-sm"
				variant={asSource ? 'secondary' : 'ghost'}
				aria-label={m.scratchpad_save_inspiration()}
				title={m.scratchpad_save_inspiration()}
				aria-pressed={asSource}
				disabled={busy}
				onclick={() => (asSource = !asSource)}><ThemeIcon role="link" class="size-4" /></Button
			>
			{#if available && !asSource}
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={loading || busy || accounts.isPending}
					onclick={() => brainstorm()}
					><ThemeIcon role="sparkles" class="size-4" />{loading
						? m.compose_ai_finding_ideas()
						: destinations.length
							? m.scratchpad_brainstorm()
							: m.scratchpad_for_linkedin()}</Button
				>
			{/if}
			<div class="flex w-full items-center justify-between gap-2 sm:ms-auto sm:w-auto">
				<span class="px-1 text-xs text-muted-foreground">{m.scratchpad_shared()}</span>
				<Button type="submit" size="sm" disabled={busy || !capture.trim()}>{m.common_add()}</Button>
			</div>
		</div>
	</form>
	{#if earlier}
		<div class="flex items-center gap-2">
			<p class="min-w-0 flex-1 truncate text-sm" dir="auto">{earlier}</p>
			<Button
				size="sm"
				variant="outline"
				disabled={busy}
				onclick={() => add(earlier, undefined, 'import')}>{m.scratchpad_recover()}</Button
			>
			<Button
				size="icon-sm"
				variant="ghost"
				aria-label={m.common_close()}
				onclick={() => (earlier = '')}><ThemeIcon role="close" class="size-4" /></Button
			>
		</div>
	{/if}
	{#if failure}<InlineNotice tone="error" message={failure} />{/if}
	{#if opportunities.length}
		<section class="grid gap-2">
			<div class="flex items-center justify-between">
				<h2 class="text-sm font-medium">{m.scratchpad_suggested()}</h2>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={m.common_close()}
					onclick={() => {
						opportunities = [];
						rememberRun('');
					}}><ThemeIcon role="close" class="size-4" /></Button
				>
			</div>
			{#each opportunities as option (option.id)}
				<Button
					class="h-auto justify-start p-3 text-start whitespace-normal"
					variant="outline"
					disabled={busy}
					onclick={() =>
						add([option.title, option.hook].filter(Boolean).join('\n\n'), undefined, 'suggestion')}
					><span class="grid min-w-0 gap-1"
						><strong class="font-medium">{option.title}</strong><span
							class="text-sm text-muted-foreground">{option.hook}</span
						></span
					></Button
				>
			{/each}
		</section>
	{/if}
	{#if collection.error}
		<InlineNotice tone="error" message={toUserMessage(collection.error, m.scratchpad_error())}>
			{#snippet actions()}<Button size="sm" variant="ghost" onclick={collection.retry}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	<div class="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-3">
		<div class="flex min-w-0 flex-1 items-center gap-2">
			<div class="min-w-32 flex-1 sm:max-w-64">
				<Input
					type="search"
					bind:value={search}
					placeholder={m.common_search()}
					aria-label={m.common_search()}
				/>
			</div>
			{#if available || ideate.status !== 'idle'}<Button size="sm" variant="ghost" onclick={builder}
					>{ideate.status === 'working'
						? m.ideate_generating()
						: ideate.status === 'ready'
							? m.ideate_resume()
							: m.scratchpad_more()}</Button
				>{/if}
		</div>
		<div
			role="group"
			aria-label={m.scratchpad_board_view()}
			class="inline-flex w-full items-center gap-0.5 rounded-lg border bg-card p-0.5 sm:w-auto"
		>
			{#each views as opt (opt.key)}
				<Button
					variant="ghost"
					size="sm"
					class={[
						'flex-1 gap-1.5 px-2.5',
						view === opt.key ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'
					]}
					aria-pressed={view === opt.key}
					onclick={() => chooseView(opt.key)}
					><ThemeIcon role={opt.icon} class="hidden size-4 sm:inline" />{opt.label}</Button
				>
			{/each}
		</div>
	</div>
	{#if loadingCollection}
		<Skeleton class="h-28 w-full" />
	{:else}
		<div class:hidden={view !== 'week'}>
			<Week
				active={view === 'week'}
				{workspaceId}
				notes={collection.planning}
				{title}
				bind:selecting
				linkDraft={async (id, date) => {
					await linkDraft(workspaceId, id, date);
				}}
			/>
		</div>
		{#if cards.length}
			<div
				class={view === 'board'
					? 'grid min-w-0 gap-3 lg:grid-cols-3'
					: 'grid min-w-0 grid-cols-1 items-start gap-3 md:grid-cols-2 2xl:grid-cols-3'}
			>
				{#each lanes as lane (lane.id)}
					<section
						aria-label={lane.title}
						class={view === 'board'
							? 'flex min-w-0 flex-col gap-2 rounded-xl bg-muted/55 p-2.5 lg:min-h-80'
							: 'contents'}
					>
						{#if view === 'board'}
							<h2 class="flex items-center gap-2 px-1 py-1 text-sm font-medium">
								{lane.title}<span
									class="rounded-md bg-background/80 px-1.5 py-0.5 text-xs text-muted-foreground tabular-nums"
									>{lane.items.length}</span
								>
							</h2>
						{/if}
						{#each lane.items as row (row.id)}
							<div class="min-w-0" style:order={view === 'board' ? undefined : row.order}>
								{#if 'note' in row}
									{@const n = row.note}
									<Item
										item={n}
										{notes}
										voices={profiles.data ?? []}
										{available}
										draft={publicationTitles.get(n.publication_id ?? '')}
										plan={() => plan({ id: n.id, label: title(n) })}
									/>
								{:else}
									{@const label = publicationTitles.get(row.id) ?? m.common_untitled_post()}
									<article
										tabindex="-1"
										id={'scratch-' + row.id}
										class="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-card-foreground"
									>
										<div class="flex items-center gap-2 text-sm text-muted-foreground">
											<ThemeIcon role="edit" class="size-4" />{m.activity_status_draft()}
										</div>
										<p class="line-clamp-6 wrap-anywhere whitespace-pre-wrap" dir="auto">{label}</p>
										<div class="flex items-center justify-between border-t pt-2">
											<Button
												size="sm"
												variant="ghost"
												onclick={() => plan({ id: row.id, label, publication: true })}
												><ThemeIcon role="calendar" class="size-4" />{m.common_plan()}</Button
											>
											<Button
												size="sm"
												variant="outline"
												href={resolveAppPath('/publications/' + encodeURIComponent(row.id))}
												>{m.common_open_draft()}</Button
											>
										</div>
									</article>
								{/if}
							</div>
						{:else}
							{#if view === 'board'}<p class="px-1 pb-1 text-sm text-muted-foreground">
									{lane.empty}
								</p>{/if}
						{/each}
					</section>
				{/each}
			</div>
		{:else if !collection.error}
			<EmptyState
				themeIconRole="file"
				title={search ? m.scratchpad_no_results() : m.scratchpad_empty()}
			/>
		{/if}
	{/if}
</div>
