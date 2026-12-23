<script lang="ts">
	import { z } from 'zod';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { auth } from '#lib/stores/auth.ts';
	import { readIdeateDraft } from '#lib/post-builder/ideate-storage.ts';
	import { tick, onMount, onDestroy, untrack } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { createQuery } from '@tanstack/svelte-query';
	import { workspaceAccountsQueryOptions, type ScratchpadItem } from '@openpost/query-catalog';
	import FilterSwitch from '#lib/components/filter-switch.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import {
		discoverPublicationOpportunities,
		type PublicationOpportunity
	} from '#lib/post-builder/client.ts';
	import { publicationMasonry } from '#lib/publication-masonry.ts';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { createCollection } from './collection.svelte.ts';
	import { captureNote, editInput, removeNote, saveNote, startPost } from './client.ts';
	import { isInspiration, splitCapture } from './plan.ts';
	import NoteDateDialog from './note-date-dialog.svelte';
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { insertIntoField } from '#lib/voice-note/insert-text.ts';
	import VoiceNote from '#lib/voice-note/voice-note.svelte';
	import Item from './item.svelte';
	import Writer from './writer.svelte';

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
	const config = createQuery(() => publicationBuilderConfigQuery());
	const available = $derived(config.data?.available === true);
	let capture = $state(''),
		search = $state(''),
		failure = $state('');
	// The component is keyed by both identities. Recover unfinished local text
	// only for its owner. Moving an older Ideas prompt into the workspace is explicit.
	const owner = untrack(() => `${$auth.user?.id ?? ''}:${workspaceId}`);
	type Editor = { note: ScratchpadItem; mode: 'adapt' | 'note' };
	let current = $state.raw<Editor>();
	let editorVersion = 0;
	/** The note turning into a post, and one key per version so a second press cannot make two. */
	let starting = $state('');
	const attempts = new Map<string, string>();
	let writer = $state<Writer>();
	let field = $state<HTMLTextAreaElement | null>(null);
	const finePointer = new MediaQuery('(pointer: fine)', true);
	const resumeKey = 'openpost:writing:' + owner;
	function close() {
		editorVersion++;
		const last = current?.note.id;
		current = undefined;
		try {
			sessionStorage.removeItem(resumeKey);
		} catch {
			/* Recovery is optional. */
		}
		// Return to the note that was open rather than the top of the page.
		if (last)
			void tick().then(() =>
				document.getElementById('scratch-' + last)?.focus({ preventScroll: false })
			);
	}
	function open(note: ScratchpadItem, mode: Editor['mode']) {
		editorVersion++;
		current = { note, mode };
		try {
			sessionStorage.setItem(resumeKey, JSON.stringify({ id: note.id, mode }));
		} catch {
			/* Recovery is optional. */
		}
	}
	async function select(note: ScratchpadItem, mode: Editor['mode']) {
		if (writer && !(await writer.finish())) return;
		const latest = notes.find((n) => n.id === note.id);
		if (latest && !controller.signal.aborted) open(latest, mode);
	}
	let draft = $state.raw<PlannableDraft | null>(null);
	let draftOpen = $state(false);
	let dated = $state.raw<ScratchpadItem>();
	let datedOpen = $state(false);
	function planDraft(id: string) {
		const post = collection.allDrafts.find((candidate) => candidate.id === id);
		if (!post) return;
		draft = {
			id,
			workspaceId,
			title: publicationTitles.get(id) ?? m.common_untitled_post(),
			revision: post.revision,
			scheduledAt: post.scheduled_at ?? ''
		};
		draftOpen = true;
	}
	function planNote(note: ScratchpadItem) {
		if (note.publication_id) return planDraft(note.publication_id);
		dated = note;
		datedOpen = true;
	}
	const localKey = 'openpost:scratchpad:' + owner;
	let earlier = $state('');
	/** Notes on their way to the server. They sit on the wall from the moment Enter is pressed. */
	type Pending = { key: number; text: string; files: File[]; error: string };
	let pending = $state.raw<Pending[]>([]);
	let sequence = 0;
	try {
		capture = sessionStorage.getItem(localKey) ?? '';
		pending = z
			.array(z.string())
			.catch([])
			.parse(JSON.parse(sessionStorage.getItem(localKey + ':unsent') ?? '[]'))
			.map((text) => ({ key: sequence++, text, files: [], error: m.scratchpad_failed() }));
		const old = readIdeateDraft('openpost:ideate:' + owner + ':navigation');
		if (old && !old.buildId && !sessionStorage.getItem(localKey + ':imported'))
			earlier = old.idea.trim();
	} catch {
		/* Local recovery is optional. */
	}
	$effect(() => {
		const value = capture;
		const unsent = pending.map((note) => note.text).filter(Boolean);
		try {
			if (value) sessionStorage.setItem(localKey, value);
			else sessionStorage.removeItem(localKey);
			if (unsent.length) sessionStorage.setItem(localKey + ':unsent', JSON.stringify(unsent));
			else sessionStorage.removeItem(localKey + ':unsent');
		} catch {
			/* Keep capture available without browser storage. */
		}
	});
	let busy = $state(false),
		loading = $state(false),
		dropping = $state(false);
	let files = $state<HTMLInputElement | null>(null);
	let opportunities = $state.raw<PublicationOpportunity[]>([]);
	const controller = new AbortController();
	onDestroy(() => controller.abort());
	let filter = $state<'notes' | 'sources' | 'drafts'>('notes');
	const tabs = $derived([
		{ key: 'notes', label: m.compose_ai_context_notes() },
		{ key: 'sources', label: m.create_work_sources() },
		{ key: 'drafts', label: m.common_drafts() }
	] as const);
	const picked = $derived(search.trim() ? '' : filter);
	function pick(next: (typeof tabs)[number]['key']) {
		search = '';
		filter = next;
	}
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
		return [...writing, ...drafts].sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
	});
	// A search looks everywhere. Otherwise a note leaves the wall once it is a post.
	const shown = $derived(
		cards.filter((row) => {
			if (search.trim()) return true;
			if ('post' in row) return filter === 'drafts';
			if (filter === 'drafts') return Boolean(row.note.publication_id || row.note.draft_text);
			return !row.note.publication_id && (filter === 'notes' || isInspiration(row.note));
		})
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
				['note', 'adapt'].includes(previous.mode) &&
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
		filter = n && !n.publication_id ? 'notes' : 'drafts';
		if (n && !n.publication_id) {
			void select(n, isInspiration(n) ? 'adapt' : 'note');
			return;
		}
		void tick().then(() => document.getElementById(target)?.focus());
	});
	/** Puts a thought on the wall at once and saves it behind. The field stays ready for the next. */
	async function keep(text: string, attached: File[] = [], retry?: number) {
		if (!text.trim() && !attached.length) return;
		const key = retry ?? sequence++;
		const note = { key, text, files: attached, error: '' };
		pending =
			retry === undefined
				? [note, ...pending]
				: pending.map((other) => (other.key === key ? note : other));
		if (retry === undefined) {
			capture = '';
			search = '';
			if (filter === 'drafts') filter = 'notes';
		}
		try {
			await captureNote(workspaceId, text, attached);
			pending = pending.filter((other) => other.key !== key);
		} catch (cause) {
			const error = toUserMessage(cause, m.scratchpad_failed());
			pending = pending.map((other) => (other.key === key ? { ...note, error } : other));
		}
	}
	async function add(text: string, kind: 'import' | 'suggestion' | 'write') {
		if (busy || !text.trim()) return;
		const startedAt = editorVersion;
		busy = true;
		failure = '';
		try {
			const parts =
				kind === 'write' ? { text, source_url: '', draft_text: text } : splitCapture(text);
			const saved = await saveNote({ workspace_id: workspaceId, ...parts });
			if (controller.signal.aborted) return;
			if (kind === 'import') {
				earlier = '';
				try {
					sessionStorage.setItem(localKey + ':imported', '1');
				} catch {
					/* The note is already saved. */
				}
			} else if (kind === 'suggestion') {
				opportunities = [];
				rememberRun('');
			} else {
				if (capture === text) capture = '';
				if (startedAt === editorVersion) await write(saved);
			}
		} catch (cause) {
			failure = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
	/** Turns a note into a draft and opens it in the composer, the one place posts are written. */
	async function write(note: ScratchpadItem) {
		if (starting) return;
		const version = note.id + ':' + note.revision;
		const key = attempts.get(version) ?? crypto.randomUUID();
		attempts.set(version, key);
		starting = note.id;
		try {
			const post = await startPost(note, key);
			if (controller.signal.aborted) return;
			if (!post.linked) showToast(m.scratchpad_link_failed(), 'warning');
			await goto(resolveAppPath('/publications/' + encodeURIComponent(post.id)));
		} catch (cause) {
			if (!controller.signal.aborted)
				showToast(toUserMessage(cause, m.scratchpad_failed()), 'error');
		} finally {
			starting = '';
		}
	}
	async function inspire(note: ScratchpadItem) {
		try {
			await saveNote({ ...editInput(note), text: '', source_excerpt: note.text }, note.id);
		} catch (cause) {
			showToast(toUserMessage(cause, m.scratchpad_failed()), 'error');
		}
	}
	// Undo writes the note again. A note other work points to is reviewed before it goes.
	async function remove(note: ScratchpadItem) {
		if (note.publication_id || notes.some((n) => n.reference_ids?.includes(note.id))) {
			void select(note, 'note');
			return;
		}
		const { expected_revision: _, ...content } = editInput(note);
		try {
			await removeNote(note);
			showToast(m.scratchpad_deleted(), 'success', {
				actionLabel: m.common_undo(),
				onAction: () =>
					void saveNote(content).catch((cause) =>
						showToast(toUserMessage(cause, m.scratchpad_failed()), 'error')
					)
			});
		} catch (cause) {
			showToast(toUserMessage(cause, m.scratchpad_failed()), 'error');
		}
	}
	// The field is ready when the page is, unless the visit is about one note.
	$effect(() => {
		if (!field || !finePointer.current || page.url.hash) return;
		const target = field;
		untrack(() => {
			if (document.activeElement === document.body) target.focus({ preventScroll: true });
		});
	});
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
			if (id && !named) void brainstorm(id);
		} catch {
			/* The browser may block persistent storage. */
		}
	});
	// A notice names its ideas, so they open on any device. From then on they are
	// this browser's ideas and the address no longer needs them.
	const named = $derived(page.url.searchParams.get('ideas'));
	$effect(() => {
		const id = named;
		if (!id) return;
		untrack(() => {
			rememberRun(id);
			void brainstorm(id);
			void goto(resolveAppPath('/ideate'), { replaceState: true, reset: false });
		});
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
				failure = toUserMessage(cause, m.compose_ai_find_ideas_failed());
			}
		} finally {
			loading = false;
		}
	}
	// The builder has a page of its own here. It keeps its idea and any running build.
	function builder() {
		void goto(resolveAppPath('/ideate?build=new'));
	}
</script>

{#snippet failed()}{#if failure}<InlineNotice tone="error" message={failure} />{/if}{/snippet}
{#snippet notesPicture()}<EmptyPicture of="notes" />{/snippet}
{#snippet card(row: (typeof cards)[number])}
	{#if 'note' in row}
		{@const n = row.note}
		<Item
			item={n}
			open={(mode) => select(n, mode)}
			write={() => write(n)}
			starting={starting === n.id}
			draft={publicationTitles.get(n.publication_id ?? '')}
			plan={() => planNote(n)}
			inspire={() => inspire(n)}
			remove={() => remove(n)}
		/>
	{:else}
		{@const label = publicationTitles.get(row.id) ?? m.common_untitled_post()}
		<article
			tabindex="-1"
			id={'scratch-' + row.id}
			class="relative flex min-w-0 scroll-mb-28 flex-col gap-2 rounded-xl border bg-card p-4 pb-2 text-card-foreground transition-colors hover:border-foreground/30 motion-reduce:transition-none"
		>
			<p class="line-clamp-4 text-sm/relaxed wrap-anywhere whitespace-pre-wrap" dir="auto">
				{label}
			</p>
			<div class="-me-2 flex items-center gap-1">
				<span class="me-auto text-xs text-muted-foreground">{m.activity_status_draft()}</span>
				<Button
					size="sm"
					variant="ghost"
					class="relative z-1 px-2"
					onclick={() => planDraft(row.id)}>{m.common_plan()}</Button
				>
				<Button
					size="sm"
					variant="ghost"
					class="static px-2 after:absolute after:inset-0 after:rounded-xl"
					href={resolveAppPath('/publications/' + encodeURIComponent(row.id))}
					>{m.common_open_post()}</Button
				>
			</div>
		</article>
	{/if}
{/snippet}

<div class="grid w-full min-w-0 gap-5">
	{#if collection.error}
		<InlineNotice tone="error" message={toUserMessage(collection.error, m.scratchpad_error())}>
			{#snippet actions()}<Button size="sm" variant="ghost" onclick={collection.retry}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	{#if current}
		{@const doc = current}
		{#key doc}
			<Writer bind:this={writer} item={doc.note} mode={doc.mode} {owner} {close} {write} />
		{/key}
	{:else}
		<form
			class={[
				'relative grid w-full min-w-0 gap-1 rounded-xl border bg-card p-3 focus-within:border-foreground/30',
				dropping && 'border-primary'
			]}
			onsubmit={(event) => {
				event.preventDefault();
				void keep(capture);
			}}
			ondragover={(event) => {
				if (!event.dataTransfer?.types.includes('Files')) return;
				event.preventDefault();
				dropping = true;
			}}
			ondragleave={(event) => {
				if (
					!(event.relatedTarget instanceof Node) ||
					!event.currentTarget.contains(event.relatedTarget)
				)
					dropping = false;
			}}
			ondrop={(event) => {
				dropping = false;
				const dropped = Array.from(event.dataTransfer?.files ?? []);
				if (!dropped.length) return;
				event.preventDefault();
				void keep(capture, dropped);
			}}
		>
			<Textarea
				bind:value={capture}
				bind:ref={field}
				aria-label={m.scratchpad_capture()}
				dir="auto"
				rows={2}
				maxlength={50000}
				class="max-h-96 min-h-16 resize-none border-0 bg-transparent px-1.5 shadow-none focus-visible:ring-0 md:text-base/relaxed"
				placeholder={dropping ? m.scratchpad_drop() : m.scratchpad_placeholder()}
				onkeydown={(event) => {
					if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
						event.preventDefault();
						void keep(capture);
					}
				}}
				onpaste={(event) => {
					const pasted = Array.from(event.clipboardData?.files ?? []);
					if (!pasted.length) return;
					event.preventDefault();
					void keep(capture, pasted);
				}}
			/>
			<Input
				class="hidden"
				aria-label={m.scratchpad_attach()}
				type="file"
				multiple
				accept="image/*,video/*"
				bind:ref={files}
				onchange={() => {
					const picked = Array.from(files?.files ?? []);
					if (files) files.value = '';
					void keep(capture, picked);
				}}
			/>
			<div class="flex min-h-8 min-w-0 items-center gap-1 [@media(pointer:coarse)]:min-h-11">
				<Button
					type="button"
					size="icon-sm"
					variant="ghost"
					aria-label={m.scratchpad_attach()}
					onclick={() => files?.click()}><ThemeIcon role="image-add" class="size-4" /></Button
				>
				<VoiceNote
					name="capture"
					saved={!capture}
					held
					insert={(text) => insertIntoField(field, text)}
				/>
				{#if available && destinations.length && !splitCapture(capture).source_url}
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class={capture.trim() ? 'max-sm:hidden' : undefined}
						disabled={loading || accounts.isPending}
						onclick={() => brainstorm()}
						><ThemeIcon role="sparkles" class="size-4" /><span class="max-sm:sr-only"
							>{loading ? m.compose_ai_finding_ideas() : m.scratchpad_brainstorm()}</span
						></Button
					>
				{/if}
				{#if capture.trim()}
					{#if splitCapture(capture).text}
						<Button
							variant="ghost"
							type="button"
							size="sm"
							class="ms-auto"
							disabled={busy}
							onclick={() => add(capture, 'write')}>{m.scratchpad_start()}</Button
						>
					{/if}
					<Button type="submit" size="sm" class={splitCapture(capture).text ? undefined : 'ms-auto'}
						>{m.scratchpad_save_note()}</Button
					>
				{:else}
					<span class="ms-auto truncate ps-2 text-xs text-muted-foreground"
						>{m.scratchpad_shared()}</span
					>
				{/if}
			</div>
		</form>
		{#if earlier}
			<div class="flex items-center gap-2">
				<p class="min-w-0 flex-1 truncate text-sm" dir="auto">{earlier}</p>
				<Button size="sm" variant="outline" disabled={busy} onclick={() => add(earlier, 'import')}
					>{m.scratchpad_recover()}</Button
				>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={m.common_close()}
					onclick={() => (earlier = '')}><ThemeIcon role="close" class="size-4" /></Button
				>
			</div>
		{/if}
		{@render failed()}
		{#if opportunities.length}
			<section class="grid gap-2" aria-label={m.scratchpad_suggested()}>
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
				<div class="grid gap-2 sm:grid-cols-2">
					{#each opportunities as option (option.id)}
						<Button
							class="h-auto items-start justify-start p-3 text-start whitespace-normal"
							variant="outline"
							disabled={busy}
							onclick={() =>
								add([option.title, option.hook].filter(Boolean).join('\n\n'), 'suggestion')}
							><span class="grid min-w-0 gap-1"
								><strong class="font-medium">{option.title}</strong><span
									class="text-sm text-muted-foreground">{option.hook}</span
								></span
							></Button
						>
					{/each}
				</div>
			</section>
		{/if}
		<div class="flex min-w-0 flex-wrap items-center gap-2">
			<FilterSwitch
				options={tabs.map((tab) => ({ value: tab.key, label: tab.label }))}
				value={picked}
				label={m.scratchpad_board_view()}
				onchange={pick}
			/>
			{#if available || ideate.status !== 'idle'}<Button size="sm" variant="ghost" onclick={builder}
					>{ideate.status === 'working'
						? m.ideate_generating()
						: ideate.status === 'ready'
							? m.ideate_resume()
							: m.scratchpad_more()}</Button
				>{/if}
			{#if workspaceCtx.currentWorkspace?.can_edit}
				<Button size="sm" variant="ghost" href={resolveAppPath('/calendar?plan=1')}
					><ThemeIcon role="calendar" class="size-4" />{m.plan_my_week()}</Button
				>
			{/if}
			<div class="min-w-40 flex-1 sm:ms-auto sm:max-w-64">
				<Input
					type="search"
					bind:value={search}
					placeholder={m.common_search()}
					aria-label={m.common_search()}
				/>
			</div>
		</div>
	{/if}

	{#if loadingCollection}
		<div class="publication-masonry">
			{#each [0, 1, 2] as index (index)}<Skeleton class="h-36 w-full rounded-xl" />{/each}
		</div>
	{:else}
		{#if !current}
			<div class="grid min-w-0 gap-3">
				<div class="publication-masonry" use:publicationMasonry data-testid="notes-wall">
					{#each pending as note (note.key)}
						<article
							class="grid min-w-0 gap-2 rounded-xl border border-dashed bg-card p-4"
							aria-busy={!note.error}
						>
							<p
								class="line-clamp-8 text-[0.9375rem]/relaxed wrap-anywhere whitespace-pre-wrap"
								dir="auto"
							>
								{note.text || note.files.map((file) => file.name).join(', ')}
							</p>
							{#if note.error}
								<InlineNotice tone="error" size="compact" message={note.error} />
								<div class="-ms-2 flex gap-1">
									<Button
										size="sm"
										variant="ghost"
										onclick={() => keep(note.text, note.files, note.key)}>{m.common_retry()}</Button
									>
									<Button
										size="sm"
										variant="ghost"
										onclick={() => (pending = pending.filter((other) => other !== note))}
										>{m.settings_backup_discard()}</Button
									>
								</div>
							{:else}
								<p class="text-xs text-muted-foreground">{m.common_saving()}</p>
							{/if}
						</article>
					{/each}
					{#each shown as row (row.id)}{@render card(row)}{/each}
				</div>
				{#if !shown.length && !pending.length && !collection.error}
					<EmptyState
						themeIconRole="file"
						title={search.trim()
							? m.scratchpad_no_results()
							: filter === 'sources'
								? m.scratchpad_empty_links()
								: filter === 'drafts'
									? m.scratchpad_empty_drafts()
									: m.scratchpad_empty()}
						picture={search.trim() || filter === 'drafts' ? undefined : notesPicture}
					/>
				{/if}
			</div>
		{/if}
	{/if}
</div>

<PlanDraftDialog bind:open={draftOpen} {draft} timeZone={workspaceCtx.settings.timezone || 'UTC'} />
<NoteDateDialog
	bind:open={datedOpen}
	note={dated}
	title={dated ? title(dated) : ''}
	timeZone={workspaceCtx.settings.timezone || 'UTC'}
/>
