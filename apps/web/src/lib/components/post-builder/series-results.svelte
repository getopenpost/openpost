<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy, untrack } from 'svelte';
	import { createQueries, queryOptions } from '@tanstack/svelte-query';
	import { publicationBuildQueryOptions, publicationBuildKeys } from '@openpost/query-catalog';
	import { publicationBuildQueryAPI } from '#lib/query/publication-builds.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { apiProblem, isAbortError, toUserMessage } from '#lib/errors.ts';
	import { client } from '#lib/api/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import {
		commitPublicationOption,
		getPublicationBuild,
		retryPublicationBuild,
		type PublicationBuild
	} from '#lib/post-builder/client.ts';
	import { renderOptionMedia } from '#lib/post-builder/visuals.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { z } from 'zod';
	let {
		build,
		onUpdated,
		onOpen,
		onWorking,
		onWritten
	}: {
		build: PublicationBuild;
		onUpdated: (build: PublicationBuild) => void;
		onOpen: (id: string) => void;
		onWorking: (working: boolean) => void;
		/** Every post being written has ended; `failed` when none of them worked out. */
		onWritten: (failed: boolean) => void;
	} = $props();
	type Concept = NonNullable<NonNullable<PublicationBuild['result']>['series']>[number];
	let selection = $state<Record<string, boolean>>({});
	let edits = $state<Record<string, { title: string; brief: string }>>({});
	let errors = $state<Record<string, string>>({});
	let busy = $state(false);
	let destroyed = false;
	const controller = new AbortController();
	const concepts = $derived(build.result?.series ?? []);
	const children = createQueries(() => ({
		queries: concepts.map((item) =>
			queryOptions({
				...publicationBuildQueryOptions(
					publicationBuildQueryAPI,
					build.workspace_id,
					item.child_build_id ?? ''
				),
				refetchInterval: (query) =>
					query.state.data?.state === 'queued' || query.state.data?.state === 'building'
						? 1500
						: false
			})
		)
	}));
	const writing = $derived(
		children.some((query) => query.data?.state === 'queued' || query.data?.state === 'building')
	);
	const working = $derived(busy || writing);
	let wrote = false;
	$effect(() => {
		if (writing) wrote = true;
		else if (wrote && !busy) {
			wrote = false;
			untrack(() => onWritten(children.every((query) => query.data?.state !== 'ready')));
		}
	});
	const selected = $derived(concepts.filter((item) => selection[item.id] !== false));
	/** The chosen posts that are drafts already, which the calendar can place. */
	const saved = $derived(
		selected.flatMap((item) => {
			const child = children[concepts.indexOf(item)]?.data;
			return child?.state === 'committed' && child.publication_id ? [child.publication_id] : [];
		})
	);
	function planSaved() {
		ideate.open = false;
		void goto(resolveAppPath(`/calendar?plan=${saved.join(',')}`));
	}
	const storageKey = $derived(
		`openpost:series:${$auth.user?.id}:${build.workspace_id}:${build.id}`
	);
	const storedSchema = z.object({
		selection: z.record(z.string(), z.boolean()),
		edits: z.record(z.string(), z.object({ title: z.string(), brief: z.string() }))
	});
	let restored = '';
	$effect(() => {
		const key = storageKey;
		if (key === restored) return;
		restored = key;
		untrack(() => {
			try {
				const parsed = storedSchema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? '{}'));
				if (parsed.success) {
					selection = parsed.data.selection;
					edits = parsed.data.edits;
				}
			} catch {
				/* Device storage is optional. */
			}
		});
	});
	$effect(() => {
		const value = JSON.stringify({ selection, edits });
		try {
			sessionStorage.setItem(storageKey, value);
		} catch {
			/* Server concepts and drafts remain recoverable. */
		}
	});
	$effect(() => onWorking(working));
	function scope() {
		const session = captureQueryMutationSession(),
			id = build.id;
		return () => !destroyed && build.id === id && queryMutationSessionIsCurrent(session);
	}
	function edit(item: Concept, key: 'title' | 'brief', value: string) {
		edits[item.id] = {
			title: edits[item.id]?.title ?? item.title,
			brief: edits[item.id]?.brief ?? item.brief,
			[key]: value
		};
	}
	async function refresh(current: () => boolean) {
		const next = await getPublicationBuild(build.id);
		if (current()) {
			onUpdated(next);
			await queryClient.invalidateQueries({
				queryKey: publicationBuildKeys.detail(build.workspace_id, build.id)
			});
		}
	}
	async function saveConcept(item: Concept, current: () => boolean) {
		const edited = edits[item.id];
		if (!edited || (edited.title === item.title && edited.brief === item.brief))
			return item.revision;
		const result = await client.PUT('/publication-builds/{id}/series/{item_id}', {
			params: { path: { id: build.id, item_id: item.id } },
			body: { expected_revision: item.revision, ...edited }
		});
		if (!current()) return;
		const saved = result.data?.result?.series?.find((entry) => entry.id === item.id);
		if (!saved) throw apiProblem(result);
		return saved.revision;
	}

	async function generateConcept(item: Concept, current: () => boolean) {
		errors[item.id] = '';
		try {
			const revision = await saveConcept(item, current);
			if (!current() || revision === undefined) return;
			const result = await client.POST('/publication-builds/{id}/series/{item_id}/generate', {
				params: { path: { id: build.id, item_id: item.id } },
				body: { expected_revision: revision }
			});
			if (result.error || !result.data) throw apiProblem(result);
		} catch (cause) {
			if (current() && !isAbortError(cause))
				errors[item.id] = toUserMessage(cause, m.series_failed());
		}
		if (current()) await refresh(current);
	}

	function pendingConcept(id: string) {
		const index = concepts.findIndex((entry) => entry.id === id);
		const item = concepts[index];
		return item?.child_build_id && children[index]?.data ? undefined : item;
	}

	async function generate(items: Concept[]) {
		if (busy) return;
		busy = true;
		const current = scope();
		try {
			// A refresh replaces the concept objects after each request. Resolve by ID.
			for (const { id } of items) {
				if (!current()) return;
				const item = pendingConcept(id);
				if (!item) continue;
				try {
					await generateConcept(item, current);
				} catch (cause) {
					if (current()) errors[id] = toUserMessage(cause, m.series_failed());
				}
			}
		} finally {
			if (current()) busy = false;
		}
	}
	async function retry(item: Concept) {
		if (!item.child_build_id || busy) return;
		const current = scope();
		busy = true;
		try {
			errors[item.id] = '';
			await retryPublicationBuild(item.child_build_id);
			if (!current()) return;
			await refresh(current);
			if (!current()) return;
			await queryClient.invalidateQueries({
				queryKey: publicationBuildKeys.detail(build.workspace_id, item.child_build_id)
			});
		} catch (cause) {
			if (current()) errors[item.id] = toUserMessage(cause, m.series_failed());
		} finally {
			if (current()) busy = false;
		}
	}
	async function saveChild(id: string, current: () => boolean) {
		const child = await getPublicationBuild(id);
		if (!current()) return;
		const option = child.result?.options?.[0];
		if (child.state !== 'ready' || !option) return;
		const media = await renderOptionMedia(build.workspace_id, option, undefined, controller.signal);
		if (!current()) return;
		await commitPublicationOption(child.id, option.id, media, option, child.revision);
		if (!current()) return;
		ui.invalidatePublications();
		await queryClient.invalidateQueries({
			queryKey: publicationBuildKeys.detail(build.workspace_id, child.id)
		});
	}

	async function saveSelected() {
		if (busy) return;
		const current = scope();
		busy = true;
		try {
			for (const item of selected) {
				if (!item.child_build_id || !current()) continue;
				try {
					errors[item.id] = '';
					await saveChild(item.child_build_id, current);
				} catch (cause) {
					if (current()) errors[item.id] = toUserMessage(cause, m.series_failed());
				}
			}
		} finally {
			if (current()) busy = false;
		}
	}
	onDestroy(() => {
		destroyed = true;
		controller.abort();
	});
</script>

<section class="grid min-w-0 grid-cols-1 gap-4 wrap-anywhere" aria-label={m.series_title()}>
	{#each concepts as item, index (item.id)}
		{@const child = children[index]?.data}
		<article class="grid min-w-0 grid-cols-1 gap-3 rounded-lg border p-4">
			<label class="flex min-h-11 items-center gap-3">
				<Checkbox
					checked={selection[item.id] !== false}
					onCheckedChange={(checked) => (selection[item.id] = checked === true)}
					disabled={busy}
				/><span class="text-ui-start font-medium" dir="auto">{item.title}</span>
			</label>
			{#if !item.child_build_id}
				<label class="grid gap-1 text-sm">
					{m.series_post_title()}<Input
						value={edits[item.id]?.title ?? item.title}
						oninput={(event) => edit(item, 'title', event.currentTarget.value)}
						maxlength={200}
						disabled={busy}
					/>
				</label>
				<label class="grid gap-1 text-sm">
					{m.series_brief()}<Textarea
						value={edits[item.id]?.brief ?? item.brief}
						oninput={(event) => edit(item, 'brief', event.currentTarget.value)}
						maxlength={1500}
						disabled={busy}
					/>
				</label>
			{:else}
				<p class="text-sm whitespace-pre-wrap">{item.brief}</p>
			{/if}
			<p class="text-sm text-muted-foreground">{item.evidence}</p>
			<p class="text-xs text-muted-foreground">
				{(item.source_refs ?? [])
					.map((ref) => build.result?.sources?.find((source) => source.id === ref)?.label ?? ref)
					.join(' · ')}
			</p>
			{#if errors[item.id]}<InlineNotice tone="error" message={errors[item.id]} />{/if}
			{#if child?.state === 'committed'}
				<Button
					multiline
					variant="outline"
					href={resolveAppPath(`/publications/${child.publication_id}`)}
				>
					{m.common_open_draft()}
				</Button>
			{:else if child?.state === 'ready'}
				<Button multiline variant="outline" onclick={() => onOpen(child.id)} disabled={busy}>
					{m.series_edit_post()}
				</Button>
			{:else if child?.state === 'queued' || child?.state === 'building'}
				<p class="text-sm" role="status">
					{m.ideate_generating()}
				</p>
			{:else if child?.state === 'failed' || child?.state === 'cancelled'}
				<InlineNotice tone="error" message={child.error_message || m.series_failed()} /><Button
					multiline
					variant="outline"
					onclick={() => void retry(item)}
					disabled={busy}
				>
					{m.common_retry()}
				</Button>
			{:else if item.child_build_id}
				<Button multiline variant="outline" onclick={() => void generate([item])} disabled={busy}>
					{m.ideate_resume()}
				</Button>
			{/if}
		</article>
	{/each}
	<div class="flex flex-wrap gap-2">
		<Button
			multiline
			onclick={() => void generate(selected)}
			disabled={busy ||
				!selected.some(
					(item) => !item.child_build_id || Boolean(children[concepts.indexOf(item)]?.error)
				)}
		>
			{m.series_generate_selected()}
		</Button>
		<Button
			multiline
			variant="outline"
			onclick={() => void saveSelected()}
			disabled={busy ||
				!selected.some((item) => children[concepts.indexOf(item)]?.data?.state === 'ready')}
		>
			{m.series_save_selected()}
		</Button>
		<Button multiline disabled={busy || !saved.length} onclick={planSaved}>
			{m.calendar_plan_draft_action()}
		</Button>
	</div>
</section>
