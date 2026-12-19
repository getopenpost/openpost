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
	import Writer from './writer.svelte';
	import type { ScratchpadItem } from '@openpost/query-catalog';
	import { isInspiration } from './plan.ts';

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
	type View = 'write' | 'board' | 'gallery' | 'week';
	const selectedView = 'openpost:create:view:' + owner;
	let view = $state<View>('write');
	type Editor = { note: ScratchpadItem; mode: 'draft' | 'adapt' | 'note'; startAI?: boolean };
	let current = $state.raw<Editor>();
	let editorVersion = 0;
	let interrupted = $state<{ id: string; startAI: boolean }>();
	const savedDraft = $derived(
		interrupted && notes.find((note) => note.id === interrupted?.id && !note.publication_id)
	);
	let writer = $state<Writer>();
	const resumeKey = 'openpost:writing:' + owner;
	function close() {
		editorVersion++;
		current = undefined;
		try {
			sessionStorage.removeItem(resumeKey);
		} catch {
			/* Recovery is optional. */
		}
	}
	function open(note: ScratchpadItem, mode: Editor['mode'], startAI = false) {
		editorVersion++;
		justSaved = false;
		if (interrupted?.id === note.id) interrupted = undefined;
		current = { note, mode, startAI };
		view = 'write';
		selecting = undefined;
		try {
			sessionStorage.setItem(resumeKey, JSON.stringify({ id: note.id, mode }));
			localStorage.setItem(selectedView, 'write');
		} catch {
			/* Recovery is optional. */
		}
	}
	async function select(note: ScratchpadItem, mode: Editor['mode'], startAI = false) {
		if (writer && !(await writer.finish())) return;
		const latest = notes.find((n) => n.id === note.id);
		if (latest && !controller.signal.aborted) open(latest, mode, startAI);
	}
	async function chooseView(next: View, selection?: typeof selecting) {
		if (writer && !(await writer.finish())) return;
		justSaved = false;
		close();
		view = next;
		selecting = selection;
		try {
			localStorage.setItem(selectedView, next);
		} catch {
			/* View preferences are optional. */
		}
	}
	function plan(next: NonNullable<typeof selecting>) {
		void chooseView('week', next);
	}
	const localKey = 'openpost:scratchpad:' + owner;
	let earlier = $state('');
	let asSource = $state(false);
	let author = $state('');
	try {
		const savedView = localStorage.getItem(selectedView);
		if (savedView === 'board' || savedView === 'gallery' || savedView === 'week') view = savedView;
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
	let justSaved = $state(false);
	let files = $state<HTMLInputElement | null>(null);
	let opportunities = $state.raw<PublicationOpportunity[]>([]);
	const controller = new AbortController();
	onDestroy(() => controller.abort());
	let filter = $state<'recent' | 'drafts' | 'sources'>('recent');
	const tabs = $derived([
		{ key: 'recent', label: m.studio_recent() },
		{ key: 'drafts', label: m.common_drafts() },
		{ key: 'sources', label: m.create_work_sources() }
	] as const);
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
	const recent = $derived(
		cards.filter((row) => {
			if (filter === 'recent') return true;
			if (filter === 'sources') return 'note' in row && isInspiration(row.note);
			return (
				'post' in row ||
				(row.note.publication_id
					? publicationTitles.has(row.note.publication_id)
					: !!row.note.draft_text)
			);
		})
	);
	const views = $derived([
		{ key: 'write', label: m.create_work_write(), icon: 'edit' },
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
	let resumed = false;
	$effect(() => {
		if (loadingCollection || resumed || collection.error) return;
		resumed = true;
		if (page.url.hash || current) return;
		try {
			const previous = JSON.parse(sessionStorage.getItem(resumeKey) || 'null');
			const note = notes.find((n) => n.id === previous?.id);
			if (
				note &&
				['draft', 'note', 'adapt'].includes(previous.mode) &&
				(previous.mode === 'note' || !note.publication_id)
			)
				open(note, previous.mode);
		} catch {
			/* Ignore invalid local state. */
		}
	});
	let focused = $state('');
	$effect(() => {
		const target = page.url.hash.slice(1);
		if (!target.startsWith('scratch-')) {
			focused = '';
			return;
		}
		if (loadingCollection || target === focused) return;
		const n = notes.find((row) => 'scratch-' + row.id === target);
		// A failed notes request must leave the handoff available for Retry.
		if (!n && !collection.drafts.some((draft) => 'scratch-' + draft.id === target)) return;
		search = '';
		focused = target;
		filter = 'recent';
		if (n && !n.publication_id) {
			void select(n, isInspiration(n) ? 'adapt' : 'draft');
			return;
		}
		void tick().then(() => document.getElementById(target)?.focus());
	});
	async function add(
		text: string,
		file?: File,
		kind: 'capture' | 'import' | 'suggestion' | 'write' | 'assist' = 'capture'
	) {
		if (busy || (!text.trim() && !file)) return;
		const startedAt = editorVersion;
		justSaved = false;
		busy = true;
		failure = '';
		try {
			const media = file
				? await uploadMediaFile({ workspaceId, file, source: 'upload' })
				: undefined;
			if (controller.signal.aborted) return;
			const parsed = splitCapture(text);
			const reference = kind === 'capture' && asSource;
			const saved = await saveNote({
				workspace_id: workspaceId,
				...(reference
					? {
							source_url: parsed.source_url,
							text: '',
							source_author: author.trim(),
							source_excerpt: parsed.text
						}
					: kind === 'write' || kind === 'assist'
						? { text, draft_text: text }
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
			} else if (
				(kind === 'capture' || kind === 'write' || kind === 'assist') &&
				capture === text
			) {
				capture = '';
				asSource = false;
				author = '';
			} else if (kind === 'suggestion') {
				opportunities = [];
				rememberRun('');
			}
			if (startedAt !== editorVersion) {
				if (kind === 'write' || kind === 'assist')
					interrupted = { id: saved.id, startAI: kind === 'assist' };
				return;
			}
			search = '';
			filter = 'recent';
			if (kind === 'write' || kind === 'assist') open(saved, 'draft', kind === 'assist');
			else if (kind === 'capture') {
				justSaved = true;
				if (isInspiration(saved)) filter = 'sources';
			}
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
		if (loading || (!destinations.length && !id)) return;
		loading = true;
		failure = '';
		opportunities = [];
		try {
			const res = await discoverPublicationOpportunities(
				{
					workspace_id: workspaceId,
					focus: Array.from(splitCapture(capture).text).slice(0, 1000).join('') || undefined,

					platforms: destinations,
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
	{#if collection.error}
		<InlineNotice tone="error" message={toUserMessage(collection.error, m.scratchpad_error())}>
			{#snippet actions()}<Button size="sm" variant="ghost" onclick={collection.retry}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	<div class="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b pb-3">
		<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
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
						'flex-1 gap-1.5 px-2',
						view === opt.key ? 'bg-accent text-accent-foreground' : 'text-muted-foreground'
					]}
					aria-pressed={view === opt.key}
					onclick={() => chooseView(opt.key)}
					><ThemeIcon role={opt.icon} class="hidden size-4 lg:inline" />{opt.label}</Button
				>
			{/each}
		</div>
	</div>
	{#snippet captureForm()}
		<form
			class={['grid min-w-0 gap-2 rounded-xl border bg-card p-3', view === 'write' && 'sm:p-5']}
			onsubmit={(e) => {
				e.preventDefault();
				void add(capture);
			}}
		>
			{#if view === 'write'}
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h2 class="flex items-center gap-2 text-sm font-semibold">
						<ThemeIcon
							role={asSource ? 'link' : 'edit'}
							class="size-4 text-muted-foreground"
						/>{asSource ? m.scratchpad_inspire() : m.create_work_new()}
					</h2>
					<span class="text-xs text-muted-foreground">{m.scratchpad_shared()}</span>
				</div>
			{/if}
			<Textarea
				bind:value={capture}
				aria-label={m.scratchpad_capture()}
				dir="auto"
				rows={view === 'write' ? 6 : 1}
				maxlength={50000}
				readonly={busy}
				oninput={() => (justSaved = false)}
				class={[
					'max-h-96 min-h-11 border-0 bg-transparent px-1 shadow-none focus-visible:ring-ring/50 md:text-base/relaxed',
					view === 'write' && 'min-h-24 sm:min-h-40'
				]}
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
					readonly={busy}
				/>
				<p class="px-1 text-xs text-muted-foreground">{m.scratchpad_source_only()}</p>
			{/if}
			<div class="flex flex-wrap items-center gap-1 border-t pt-2">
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
					aria-pressed={asSource}
					disabled={busy}
					onclick={() => {
						justSaved = false;
						asSource = !asSource;
					}}><ThemeIcon role="link" class="size-4" /></Button
				>
				{#if available && !asSource && destinations.length && !splitCapture(capture).source_url}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={loading || busy || accounts.isPending}
						onclick={() => brainstorm()}
						><ThemeIcon role="sparkles" class="size-4" />{loading
							? m.compose_ai_finding_ideas()
							: m.scratchpad_brainstorm()}</Button
					>
				{/if}
				<div class="ms-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
					{#if !asSource && splitCapture(capture).text.trim()}
						{#if available}<Button
								variant="ghost"
								type="button"
								size="sm"
								disabled={busy}
								onclick={() => add(capture, undefined, 'assist')}
								><ThemeIcon role="sparkles" class="size-4" />{m.scratchpad_write()}</Button
							>{/if}
						<Button
							variant="outline"
							type="button"
							size="sm"
							disabled={busy}
							onclick={() => add(capture, undefined, 'write')}>{m.scratchpad_start()}</Button
						>
					{/if}
					<div aria-live="polite">
						{#if justSaved}
							<span class="flex items-center gap-1 px-2 text-sm text-muted-foreground">
								<ThemeIcon role="check" class="size-4" />{m.image_editor_saved()}
							</span>
						{:else}
							<Button type="submit" size="sm" disabled={busy || !capture.trim()}
								>{asSource || splitCapture(capture).source_url
									? m.create_work_save_source()
									: m.scratchpad_save_note()}</Button
							>
						{/if}
					</div>
				</div>
				{#if view !== 'write'}<span class="w-full px-1 text-xs text-muted-foreground"
						>{m.scratchpad_shared()}</span
					>{/if}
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
							add(
								[option.title, option.hook].filter(Boolean).join('\n\n'),
								undefined,
								'suggestion'
							)}
						><span class="grid min-w-0 gap-1"
							><strong class="font-medium">{option.title}</strong><span
								class="text-sm text-muted-foreground">{option.hook}</span
							></span
						></Button
					>
				{/each}
			</section>
		{/if}
	{/snippet}
	{#if savedDraft && interrupted}
		{@const draft = savedDraft}
		{@const startAI = interrupted.startAI}
		<InlineNotice
			tone="success"
			size="compact"
			message={m.scratchpad_saved_draft()}
			onDismiss={() => (interrupted = undefined)}
			dismissLabel={m.common_dismiss()}
		>
			{#snippet actions()}
				<Button size="sm" variant="ghost" onclick={() => select(draft, 'draft', startAI)}
					>{m.sidebar_resume_draft_action()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if view !== 'write'}{@render captureForm()}{/if}

	{#if loadingCollection}
		<Skeleton class="h-28 w-full" />
	{:else}
		<div class:hidden={view !== 'week'}>
			<Week
				drafts={collection.drafts}
				active={view === 'week'}
				{workspaceId}
				notes={collection.planning}
				{title}
				bind:selecting
				linkDraft={(id, date) => linkDraft(workspaceId, id, date)}
			/>
		</div>
		{#snippet card(row: (typeof cards)[number])}{#if 'note' in row}
				{@const n = row.note}
				<Item
					item={n}
					compact={view === 'write'}
					selected={current?.note.id === n.id}
					open={(mode) => select(n, mode)}
					draft={publicationTitles.get(n.publication_id ?? '')}
					plan={() => plan({ id: n.id, label: title(n) })}
				/>
			{:else}
				{@const label = publicationTitles.get(row.id) ?? m.common_untitled_post()}
				<article
					tabindex="-1"
					id={'scratch-' + row.id}
					class={view === 'write'
						? 'grid min-w-0 gap-1 px-2 py-2.5'
						: 'grid min-w-0 gap-2 rounded-xl border border-border/70 bg-card p-3 text-card-foreground'}
				>
					<div class="flex items-center gap-1.5 text-xs text-muted-foreground">
						<ThemeIcon role="edit" class="size-4" />{m.activity_status_draft()}
					</div>
					<p
						class="line-clamp-4 text-sm wrap-anywhere whitespace-pre-wrap"
						class:font-medium={view === 'write'}
						dir="auto"
					>
						{label}
					</p>
					<div class="flex flex-wrap items-center justify-between gap-1">
						<Button
							size="sm"
							variant="ghost"
							onclick={() => plan({ id: row.id, label, publication: true })}
							><ThemeIcon role="calendar" class="size-4" />{m.common_plan()}</Button
						>
						<Button
							size="sm"
							variant={view === 'write' ? 'ghost' : 'outline'}
							href={resolveAppPath('/publications/' + encodeURIComponent(row.id))}
							>{m.common_open_draft()}</Button
						>
					</div>
				</article>
			{/if}
		{/snippet}
		{#if view === 'write'}
			<div
				class="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.65fr)]"
			>
				<div class="grid min-w-0 gap-3 lg:col-start-2 lg:row-start-1">
					{#if current}
						{@const doc = current}
						{#key doc}
							<Writer
								bind:this={writer}
								item={doc.note}
								mode={doc.mode}
								{owner}
								{notes}
								{available}
								startAI={doc.startAI}
								voices={profiles.data ?? []}
								{close}
								{open}
							/>
						{/key}
					{:else}
						{@render captureForm()}
					{/if}
				</div>
				<div class="grid min-w-0 lg:col-start-1 lg:row-start-1">
					<div class="flex min-w-0 flex-wrap items-center gap-0.5 border-b pb-2">
						{#each tabs as tab (tab.key)}
							<Button
								variant="ghost"
								size="sm"
								class={[
									'px-2.5',
									filter === tab.key ? 'bg-muted text-foreground' : 'text-muted-foreground'
								]}
								aria-pressed={filter === tab.key}
								onclick={() => (filter = tab.key)}>{tab.label}</Button
							>
						{/each}
						{#if current}<Button
								size="icon-sm"
								variant="ghost"
								class="ms-auto"
								aria-label={m.create_work_new()}
								onclick={() => chooseView('write')}><ThemeIcon role="add" class="size-4" /></Button
							>{/if}
					</div>
					<div class="min-w-0 divide-y divide-border/70">
						{#each recent as row (row.id)}
							<div class="py-1">{@render card(row)}</div>
						{:else}
							<p class="px-2 py-4 text-sm text-muted-foreground">
								{search
									? m.scratchpad_no_results()
									: filter === 'sources'
										? m.scratchpad_empty_links()
										: filter === 'drafts'
											? m.scratchpad_empty_drafts()
											: m.scratchpad_empty()}
							</p>
						{/each}
					</div>
				</div>
			</div>
		{:else if cards.length}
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
								{@render card(row)}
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
