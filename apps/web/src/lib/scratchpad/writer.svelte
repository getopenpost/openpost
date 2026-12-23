<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { beforeNavigate, goto } from '$app/navigation';
	import { onMount, onDestroy, tick, untrack } from 'svelte';
	import {
		mediaMetadataQueryOptions,
		workspaceSocialSetsQueryOptions,
		type ScratchpadItem,
		type VoiceProfile
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import {
		accountDisplayName,
		destinationAccountLabel
	} from '#lib/components/account-presentation.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { createDraft, editInput, saveNote } from './client.ts';
	import { isInspiration } from './plan.ts';
	import { workingCopy } from './working-copy.svelte.ts';
	import RememberEdit from './remember-edit.svelte';

	let {
		item,
		owner,
		mode,
		notes,
		voices,
		accounts,
		available,
		close,
		open
	}: {
		item: ScratchpadItem;
		owner: string;
		mode: 'note' | 'adapt' | 'draft';
		notes: ScratchpadItem[];
		voices: VoiceProfile[];
		accounts: SocialAccount[];
		available: boolean;
		close: () => void;
		open: (note: ScratchpadItem, action: 'draft' | 'note' | 'adapt') => void;
	} = $props();
	const copy = untrack(() => workingCopy(item, owner));
	const form = copy.form;
	const workspaceId = untrack(() => item.workspace_id);
	const initial = untrack(() => item);
	const reference = $derived(isInspiration(item));
	const sources = $derived(notes.filter((n) => form.reference_ids?.includes(n.id)));
	const choices = $derived(
		notes.filter((n) => n.id !== item.id && isInspiration(n) && !form.reference_ids?.includes(n.id))
	);
	const candidates = $derived(
		notes.filter(
			(n) => !n.publication_id && n.id !== item.id && !isInspiration(n) && (n.draft_text || n.text)
		)
	);
	let root: HTMLElement;
	let working = $state(false);
	let suggesting = $state(false);
	let pendingSuggestion: AbortController | undefined;
	let reading = $state(false);
	let removing = $state(false);
	let error = $state('');
	let response = $state('');
	let selectSource = $state(false);
	let editingExcerpt = $state(false);
	const maxSources = 32;
	const fullSources = $derived((form.reference_ids?.length ?? 0) >= maxSources);
	let filter = $state('');
	let teach = $state(false);
	let details = $state(false);
	let kept = $state<{ original: string; before: string; voiceId?: string }>();
	let suggestion = $state<{
		text: string;
		voice_profile_id?: string;
		voice_name?: string;
		example_count: number;
	}>();
	const effective = $derived(
		voices.find((v) => v.id === (form.voice_profile_id || voices.find((p) => p.is_default)?.id))
	);
	const taughtVoice = $derived(voices.find((v) => v.id === kept?.voiceId));
	const hasExample = $derived(
		Boolean(form.source_excerpt?.trim() || sources.some((s) => s.source_excerpt.trim()))
	);
	const controller = new AbortController();
	const adapting = untrack(() => mode === 'adapt');
	const writing = untrack(() => mode === 'draft');
	const responseKey = 'openpost:reply:' + untrack(() => owner) + ':' + initial.id;
	if (writing && !form.draft_text && !copy.dirty) form.draft_text = form.text ?? '';
	if (adapting) {
		try {
			// What someone wrote beside the source is where their version starts.
			response = sessionStorage.getItem(responseKey) ?? form.text ?? '';
		} catch {
			/* Storage can be disabled. */
		}
	}
	function cacheResponse(value: string) {
		response = value;
		try {
			if (value) sessionStorage.setItem(responseKey, value);
			else sessionStorage.removeItem(responseKey);
		} catch {
			/* Storage can be disabled. */
		}
	}
	onMount(() => {
		const field = root.querySelector<HTMLTextAreaElement>(
			writing || adapting ? '[data-post-text]' : 'textarea'
		);
		field?.focus({ preventScroll: true });
		root.scrollIntoView({ block: 'start' });
	});
	onDestroy(() => {
		controller.abort();
		copy.dispose();
	});
	// Only resume the most recent request. A failed save keeps the writer open.
	let requestedNavigation: (() => void) | undefined;
	function settleNavigation(saved: boolean) {
		const resume = requestedNavigation;
		requestedNavigation = undefined;
		if (saved && !controller.signal.aborted) resume?.();
	}
	beforeNavigate((navigation) => {
		const writingPost = working && !suggesting;
		if (navigation.shallow || (!copy.dirty && !writingPost)) return;
		if (navigation.willUnload) {
			if (copy.dirty && !copy.local) navigation.cancel();
			return;
		}
		const target = navigation.to?.url;
		if (!target) return;
		const delta = navigation.type === 'popstate' ? navigation.delta : undefined;
		navigation.cancel();
		requestedNavigation = () => {
			if (delta) history.go(delta);
			else void goto(target);
		};
		if (!writingPost) void copy.flush().then((saved) => settleNavigation(Boolean(saved)));
	});
	export async function finish() {
		if ((working && !suggesting) || reading) return false;
		return !copy.dirty || !!(await copy.flush());
	}
	async function done() {
		if (await finish()) close();
	}
	// A successful write returns its editor transition. Wait to leave until it commits.
	async function run(task: () => Promise<void | (() => void)>) {
		if (working) return;
		working = true;
		error = '';
		try {
			const transition = await task();
			if (transition && !controller.signal.aborted) {
				working = false;
				transition();
				settleNavigation(true);
			}
		} catch (cause) {
			if (!controller.signal.aborted && !pendingSuggestion?.signal.aborted)
				error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			if (!suggesting) requestedNavigation = undefined;
			working = false;
			suggesting = false;
			pendingSuggestion = undefined;
		}
	}
	function update(text: string) {
		pendingSuggestion?.abort();
		form.draft_text = text;
		suggestion = undefined;
		teach = false;
		copy.changed();
	}
	function toggleSource(id: string) {
		const refs = form.reference_ids ?? [];
		if (fullSources && !refs.includes(id)) return;
		pendingSuggestion?.abort();
		form.reference_ids = refs.includes(id) ? refs.filter((k) => k !== id) : [...refs, id];
		selectSource = false;
		filter = '';
		suggestion = undefined;
		copy.changed();
	}
	async function readLink() {
		const url = form.source_url;
		const excerpt = form.source_excerpt;
		if (!url || reading || working) return;
		const current = () =>
			!controller.signal.aborted && form.source_url === url && form.source_excerpt === excerpt;
		reading = true;
		error = '';
		try {
			const preview = await queryClient.query({
				...linkPreviewQuery(url),
				retry: false
			});
			if (!current()) return;
			const snippet = [preview.title, preview.description].filter(Boolean).join('\n\n');
			if (!snippet) error = m.scratchpad_preview_missing();
			else {
				form.source_excerpt = snippet.slice(0, 50000);
				copy.changed();
			}
		} catch {
			if (current()) error = m.scratchpad_preview_missing();
		} finally {
			reading = false;
		}
	}
	function useSource(note?: ScratchpadItem) {
		if (
			note?.reference_ids &&
			note.reference_ids.length >= maxSources &&
			!note.reference_ids.includes(initial.id)
		) {
			error = m.create_work_source_limit();
			return;
		}
		void run(async () => {
			if (!(await copy.flush())) return;
			const next = note
				? {
						...editInput(note),
						reference_ids: [...new Set([initial.id, ...(note.reference_ids ?? [])])]
					}
				: { workspace_id: workspaceId, text: response.trim(), reference_ids: [initial.id] };
			const saved = await saveNote(next, note?.id);
			if (controller.signal.aborted) return;
			if (!note) cacheResponse('');
			return () => open(saved, 'draft');
		});
	}
	// The post starts on the last accounts used here, or on the default Social Set.
	const accountsKey = 'openpost:create:accounts:' + untrack(() => owner);
	const usable = $derived(accounts.filter((account) => account.is_active));
	const socialSets = createQuery(() => ({
		...workspaceSocialSetsQueryOptions(queryAPI, workspaceId),
		enabled: writing
	}));
	let chosen = $state<string[] | undefined>(readAccounts());
	function readAccounts() {
		try {
			const saved: unknown = JSON.parse(localStorage.getItem(accountsKey) ?? 'null');
			if (Array.isArray(saved)) return saved.filter((id) => typeof id === 'string');
		} catch {
			/* Start from the default Social Set. */
		}
	}
	const accountIds = $derived.by(() => {
		const ids =
			chosen ??
			(socialSets.data?.find((set) => set.is_default)?.accounts ?? []).map(
				(member) => member.social_account_id
			);
		return usable.filter((account) => ids.includes(account.id)).map((account) => account.id);
	});
	function toggleAccount(id: string) {
		chosen = accountIds.includes(id)
			? accountIds.filter((other) => other !== id)
			: [...accountIds, id];
		try {
			localStorage.setItem(accountsKey, JSON.stringify(chosen));
		} catch {
			/* The choice still applies to this post. */
		}
	}
	const pictures = createQuery(() =>
		mediaMetadataQueryOptions(mediaQueryAPI, workspaceId, form.media_ids ?? [])
	);
	let attempt = { content: '', key: '' };
	function createPost() {
		void run(async () => {
			if (!copy.dirty && initial.draft_text !== form.draft_text) copy.changed();
			const saved = await copy.flush();
			if (!saved || controller.signal.aborted) return;
			const content = JSON.stringify([saved.draft_text, saved.media_ids, accountIds]);
			if (attempt.content !== content) attempt = { content, key: crypto.randomUUID() };
			const post = await createDraft(saved, accountIds, attempt.key);
			if (controller.signal.aborted) return;
			if (post.linked) showToast(m.scratchpad_saved_draft(), 'success');
			else showToast(m.scratchpad_link_failed(), 'warning');
			return () => {
				close();
				// Someone who already left for another page goes there instead.
				if (!requestedNavigation)
					void goto(resolveAppPath('/publications/' + encodeURIComponent(post.id)));
			};
		});
	}
	function suggest(action: 'write' | 'shorten' | 'adapt') {
		void run(async () => {
			suggesting = true;
			const pending = new AbortController();
			pendingSuggestion = pending;
			const saved = await copy.flush();
			if (!saved || controller.signal.aborted || pending.signal.aborted) return;
			const text = form.draft_text ?? '';
			if (Array.from(text).length > 12000) {
				error = m.create_work_too_long();
				return;
			}
			const { data, error: problem } = await client.POST('/scratchpad/suggest', {
				body: {
					workspace_id: workspaceId,
					item_id: saved.id,
					expected_revision: saved.revision,
					text,
					mode: action,
					voice_profile_id: form.voice_profile_id || undefined
				},
				signal: AbortSignal.any([controller.signal, pending.signal])
			});
			if (pending.signal.aborted || controller.signal.aborted) return;
			if (problem || !data?.text) throw problem ?? new Error(m.compose_ai_build_failed());
			suggestion = data;
			await tick();
			root.querySelector('[data-suggestion]')?.scrollIntoView({ block: 'nearest' });
		});
	}
	function keep() {
		if (!suggestion) return;
		kept = {
			original: suggestion.text,
			before: form.draft_text ?? '',
			voiceId: suggestion.voice_profile_id
		};
		update(suggestion.text);
	}
	function discard() {
		copy.discard();
		close();
	}
	function exampleCount(count: number) {
		return count === 1 ? m.create_voice_examples_one() : m.create_voice_examples_count({ count });
	}
	function sourceLabel(n: ScratchpadItem) {
		return (
			n.source_author ||
			(n.source_url && URL.canParse(n.source_url) ? new URL(n.source_url).hostname : '') ||
			m.scratchpad_inspire()
		);
	}
</script>

<svelte:window
	onkeydown={(e) => {
		if (
			e.target instanceof Node &&
			root.contains(e.target) &&
			e.key === 'Escape' &&
			!e.defaultPrevented &&
			!teach
		) {
			e.stopPropagation();
			if (suggestion) suggestion = undefined;
			else if (selectSource) selectSource = false;
			else if (removing && !working) removing = false;
			else void done();
		}
	}}
/>

{#snippet sourceCard(source: ScratchpadItem)}
	<div class="min-w-0 rounded-lg bg-muted/60 p-3 text-sm">
		<div class="flex items-center gap-2 text-muted-foreground">
			<ThemeIcon role="link" class="size-3.5 shrink-0" />
			{#if source.source_url}<a
					class="truncate hover:underline"
					href={source.source_url}
					target="_blank"
					rel="noopener noreferrer">{sourceLabel(source)}</a
				>
			{:else}<span class="truncate">{sourceLabel(source)}</span>{/if}
			{#if source.id !== item.id}
				<Button
					class="ms-auto"
					size="icon-sm"
					variant="ghost"
					aria-label={m.create_work_detach()}
					disabled={working}
					onclick={() => toggleSource(source.id)}
					><ThemeIcon role="close" class="size-3.5" /></Button
				>
			{/if}
		</div>
		{#if source.source_excerpt}
			<p dir="auto" class="max-h-40 overflow-auto wrap-anywhere whitespace-pre-line">
				{source.source_excerpt}
			</p>
		{:else}<p class="text-xs text-muted-foreground">{m.scratchpad_blank_source()}</p>{/if}
	</div>
{/snippet}

<section
	class={[
		'w-full min-w-0 scroll-mt-20 space-y-4 rounded-xl border bg-card p-4 text-card-foreground sm:p-5',
		!writing && !adapting && 'max-w-2xl'
	]}
	bind:this={root}
	aria-label={writing
		? m.scratchpad_draft()
		: adapting
			? m.scratchpad_start()
			: m.scratchpad_edit()}
>
	<div class="flex flex-wrap items-center gap-2">
		<h2 class="text-sm font-medium">
			{writing || adapting ? m.scratchpad_start() : m.scratchpad_edit()}
		</h2>
		<span class="ms-auto text-xs text-muted-foreground" aria-live="polite">
			{copy.saving
				? m.common_saving()
				: copy.dirty
					? copy.local
						? m.image_editor_public_saved_device()
						: m.templates_unsaved()
					: writing
						? m.scratchpad_note_saved()
						: m.image_editor_saved()}
		</span>
		<Button
			size="icon-sm"
			variant="ghost"
			aria-label={m.common_close()}
			disabled={(working && !suggesting) || reading}
			onclick={done}><ThemeIcon role="close" class="size-4" /></Button
		>
	</div>
	{#if copy.error}
		<InlineNotice tone="error" message={copy.error}>
			{#snippet actions()}
				<Button
					size="sm"
					variant="ghost"
					disabled={working || copy.saving}
					onclick={() => copy.flush()}>{m.common_retry()}</Button
				>
				<Button size="sm" variant="ghost" onclick={discard} disabled={working || copy.saving}
					>{m.create_work_revert()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if writing}
		<div class="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-8">
			<div class="grid min-w-0 content-start gap-3">
				<Textarea
					aria-label={m.scratchpad_note()}
					dir="auto"
					placeholder={m.scratchpad_note()}
					maxlength={50000}
					rows={2}
					readonly={working}
					value={form.text}
					oninput={(event) => {
						form.text = event.currentTarget.value;
						copy.changed();
					}}
					class="max-h-[40dvh] min-h-16 resize-none rounded-none border-0 bg-transparent px-1 text-muted-foreground shadow-none focus-visible:text-foreground focus-visible:ring-0"
				/>
				{#if pictures.data?.media?.length}
					<div class="grid grid-cols-3 gap-2 px-1">
						{#each pictures.data.media as asset (asset.id)}
							<MediaThumbnail
								item={{ ...asset, url: asset.url ?? '', mime_type: asset.mime_type ?? '' }}
								class="aspect-square w-full rounded-lg object-cover"
							/>
						{/each}
					</div>
				{/if}
				{#if form.source_url || form.source_excerpt}
					{@render sourceCard(item)}
				{/if}
				{#each sources as source (source.id)}{@render sourceCard(source)}{/each}
				{#if choices.length || selectSource}
					<Button
						size="sm"
						class="justify-self-start text-muted-foreground"
						variant="ghost"
						disabled={working}
						aria-expanded={selectSource}
						onclick={() => (selectSource = !selectSource)}
						><ThemeIcon role="link" class="size-4" />{m.create_work_add_source()}</Button
					>
				{/if}
				{#if selectSource && fullSources}
					<p class="text-sm text-muted-foreground">{m.create_work_source_limit()}</p>
				{:else if selectSource}
					<div class="grid min-w-0 gap-2 rounded-lg border p-2">
						<Input
							type="search"
							bind:value={filter}
							placeholder={m.create_work_search()}
							aria-label={m.create_work_search()}
						/>
						<div class="grid max-h-48 min-w-0 gap-1 overflow-y-auto">
							{#each choices.filter((n) => [n.text, n.source_author, n.source_url, n.source_excerpt]
									.join(' ')
									.toLowerCase()
									.includes(filter.trim().toLowerCase())) as n (n.id)}
								<Button
									variant="ghost"
									class="h-auto min-w-0 justify-start py-2 text-start"
									disabled={working}
									onclick={() => toggleSource(n.id)}
									><span class="line-clamp-2 min-w-0 wrap-anywhere whitespace-normal"
										>{sourceLabel(n)} · {n.source_excerpt || n.text || n.source_url}</span
									></Button
								>
							{:else}<p class="p-2 text-sm text-muted-foreground">
									{m.scratchpad_empty_links()}
								</p>{/each}
						</div>
					</div>
				{/if}
			</div>
			<div class="grid min-w-0 content-start gap-3 lg:border-s lg:ps-8">
				<Textarea
					data-post-text
					aria-label={m.scratchpad_draft()}
					bind:value={form.draft_text}
					oninput={(e) => update(e.currentTarget.value)}
					class="max-h-[50dvh] min-h-44 resize-none border-0 bg-transparent px-1 shadow-none focus-visible:ring-0 md:text-base/relaxed"
					rows={6}
					maxlength={50000}
					placeholder={m.scratchpad_take()}
					dir="auto"
					readonly={working && !suggesting}
				/>
				{#if suggestion}
					<div
						data-suggestion
						class="space-y-3 rounded-xl border border-primary/25 bg-accent/30 p-4"
					>
						<div class="flex flex-wrap items-center gap-2 text-sm">
							<ThemeIcon role="sparkles" class="size-4 text-primary" /><strong class="font-medium"
								>{m.create_work_suggestion()}</strong
							>
							{#if suggestion.voice_name}<span class="text-xs text-muted-foreground"
									>{suggestion.voice_name} · {exampleCount(suggestion.example_count)}</span
								>{/if}
						</div>
						<p class="wrap-anywhere whitespace-pre-wrap" dir="auto">{suggestion.text}</p>
						<div class="flex flex-wrap items-center gap-1">
							<Button size="sm" disabled={working} onclick={keep}>{m.create_work_keep()}</Button>
							<Button size="sm" variant="ghost" onclick={() => (suggestion = undefined)}
								>{m.common_dismiss()}</Button
							>
						</div>
					</div>
				{:else if kept}
					{#if teach && taughtVoice}
						<RememberEdit
							{workspaceId}
							profile={taughtVoice}
							original={kept.original}
							preferred={form.draft_text ?? ''}
							onDone={(saved) => {
								teach = false;
								if (saved) kept = undefined;
							}}
						/>
					{:else}
						<div class="flex items-center justify-between gap-2">
							{#if taughtVoice && form.draft_text?.trim() && kept.original !== form.draft_text}
								<Button size="sm" variant="ghost" onclick={() => (teach = true)}
									>{m.create_voice_remember_heading()}</Button
								>
							{/if}
							{#if kept.original === form.draft_text}
								<Button
									size="sm"
									variant="ghost"
									disabled={working}
									onclick={() => {
										if (kept) update(kept.before);
										kept = undefined;
									}}>{m.common_undo()}</Button
								>
							{/if}
						</div>
					{/if}
				{/if}
				{#if available}<div class="space-y-3">
						<div class="flex flex-wrap items-center gap-1">
							{#if available}
								<Button
									variant="ghost"
									size="sm"
									disabled={working || !(form.draft_text?.trim() || form.text?.trim())}
									onclick={() => suggest(hasExample ? 'adapt' : 'write')}
								>
									<ThemeIcon role="sparkles" class="size-4" />{working
										? m.common_loading()
										: hasExample
											? m.scratchpad_adapt()
											: m.scratchpad_write()}
								</Button>
								<Button
									variant="ghost"
									size="sm"
									disabled={working || !form.draft_text?.trim()}
									onclick={() => suggest('shorten')}>{m.create_work_shorten()}</Button
								>
							{/if}
						</div>
						{#if available}
							<div class="flex flex-wrap items-center gap-2">
								{#if voices.length}
									<div class="min-w-0 flex-1">
										<AppSelect
											value={form.voice_profile_id || ''}
											ariaLabel={m.scratchpad_voice()}
											disabled={working}
											onValueChange={(id) => {
												form.voice_profile_id = id;
												kept = undefined;
												suggestion = undefined;
												copy.changed();
											}}
											options={[
												{ value: '', label: m.compose_ai_default_voice() },
												...voices.map((v) => ({ value: v.id, label: v.name }))
											]}
										/>
									</div>
									{#if effective?.definition.examples?.length}
										<Button
											size="sm"
											variant="ghost"
											onclick={() => (details = !details)}
											aria-expanded={details}
											>{exampleCount(effective.definition.examples.length)}</Button
										>
									{:else}
										<Button size="sm" variant="ghost" href={resolveAppPath('/voice-profiles')}
											>{m.create_work_teach()}</Button
										>
									{/if}
								{:else}<Button variant="ghost" size="sm" href={resolveAppPath('/voice-profiles')}
										><ThemeIcon role="user" class="size-4" />{m.create_work_teach()}</Button
									>{/if}
							</div>
							{#if details && effective}
								<div class="space-y-2 text-sm">
									<p class="font-medium">{effective.name}</p>
									{#each effective.definition.examples ?? [] as sample}
										<p
											class="line-clamp-4 border-s-2 ps-3 wrap-anywhere whitespace-pre-wrap text-muted-foreground"
											dir="auto"
										>
											{sample.text}
										</p>
									{/each}
									<Button size="sm" variant="ghost" href={resolveAppPath('/voice-profiles')}
										>{m.ideate_voice_profiles()}</Button
									>
								</div>
							{/if}
						{/if}
					</div>{/if}
				<div class="flex min-w-0 flex-wrap items-center gap-3 border-t pt-4">
					{#if usable.length}
						<div
							role="group"
							aria-label={m.common_accounts()}
							class="flex min-w-0 flex-wrap gap-1.5"
						>
							{#each usable as account (account.id)}
								{@const on = accountIds.includes(account.id)}
								<button
									type="button"
									aria-pressed={on}
									aria-label={destinationAccountLabel(account)}
									title={destinationAccountLabel(account)}
									disabled={working}
									onclick={() => toggleAccount(account.id)}
									class={[
										'rounded-full p-1 transition-opacity ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none [@media(pointer:coarse)]:p-2',
										on
											? 'ring-2 ring-primary'
											: 'opacity-45 hover:opacity-100 focus-visible:opacity-100'
									]}
								>
									<SocialAccountAvatar
										name={accountDisplayName(account)}
										platform={account.platform}
										avatarUrl={account.account_avatar_url}
									/>
								</button>
							{/each}
						</div>
					{/if}
					<Button
						class="ms-auto"
						disabled={working || !form.draft_text?.trim()}
						onclick={createPost}>{m.common_create_draft()}</Button
					>
				</div>
				<p class="text-end text-xs text-muted-foreground">{m.scratchpad_publish_warning()}</p>
			</div>
		</div>
	{:else if adapting}
		<div class="grid min-w-0 gap-5 lg:grid-cols-2 lg:gap-8">
			<div class="grid min-w-0 content-start gap-2 self-start rounded-lg bg-muted/50 p-3 text-sm">
				<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
					<strong class="truncate font-medium">{sourceLabel(item)}</strong>
					<span class="text-xs text-muted-foreground">{m.scratchpad_source_only()}</span>
				</div>
				{#if form.source_excerpt && !editingExcerpt}
					<p class="max-h-52 overflow-auto wrap-anywhere whitespace-pre-line" dir="auto">
						{form.source_excerpt}
					</p>
				{:else}
					{#if !form.source_excerpt}<p>{m.scratchpad_blank_source()}</p>
						{#if form.source_url}<Button
								size="sm"
								class="justify-self-start"
								variant="outline"
								onclick={readLink}
								disabled={reading || working}
								>{reading ? m.common_loading() : m.scratchpad_preview()}</Button
							>{/if}
					{/if}
					<Textarea
						aria-label={m.scratchpad_quote()}
						placeholder={m.scratchpad_reference_hint()}
						rows={2}
						maxlength={50000}
						disabled={reading || working}
						value={form.source_excerpt ?? ''}
						oninput={(e) => {
							editingExcerpt = true;
							form.source_excerpt = e.currentTarget.value;
							copy.changed();
						}}
					/>
				{/if}
			</div>
			<div class="grid min-w-0 content-start gap-3">
				<h3 class="text-sm font-medium">{m.create_work_version()}</h3>
				<Textarea
					data-post-text
					rows={6}
					aria-label={m.scratchpad_take()}
					placeholder={m.create_work_facts()}
					value={response}
					oninput={(e) => cacheResponse(e.currentTarget.value)}
					maxlength={50000}
					disabled={working}
				/>
				<Button
					size="sm"
					class="justify-self-end"
					disabled={working || reading || !response.trim()}
					onclick={() => useSource()}>{m.compose_ai_continue()}</Button
				>
				{#if candidates.length}
					<h3 class="border-t pt-4 text-sm font-medium">{m.scratchpad_choose()}</h3>
					<div class="grid max-h-52 min-w-0 gap-1 overflow-y-auto">
						{#each candidates as candidate (candidate.id)}
							<Button
								variant="ghost"
								class="h-auto w-full min-w-0 justify-start py-2 text-start"
								disabled={working || reading}
								onclick={() => useSource(candidate)}
								><ThemeIcon role="file" class="size-4 shrink-0" /><span class="truncate" dir="auto"
									>{candidate.draft_text || candidate.text}</span
								></Button
							>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	{:else}
		<div class="grid min-w-0 gap-3">
			<Textarea
				aria-label={m.scratchpad_note()}
				dir="auto"
				class="md:text-base/relaxed"
				placeholder={m.scratchpad_note()}
				maxlength={50000}
				rows={4}
				disabled={working}
				bind:value={form.text}
				oninput={() => queueMicrotask(copy.changed)}
			/>
			<Input
				type="url"
				aria-label={m.scratchpad_source()}
				placeholder={m.scratchpad_source()}
				disabled={working}
				bind:value={form.source_url}
				oninput={() => queueMicrotask(copy.changed)}
			/>
			{#if reference || form.source_url || form.source_excerpt}
				<Input
					aria-label={m.scratchpad_author()}
					placeholder={m.scratchpad_author()}
					disabled={working}
					bind:value={form.source_author}
					maxlength={500}
					oninput={() => queueMicrotask(copy.changed)}
				/>
				<Textarea
					aria-label={m.scratchpad_quote()}
					placeholder={m.scratchpad_reference_hint()}
					rows={4}
					disabled={working}
					bind:value={form.source_excerpt}
					maxlength={50000}
					oninput={() => queueMicrotask(copy.changed)}
				/>
				{#if form.source_url && !form.source_excerpt}
					<Button size="sm" variant="outline" onclick={readLink} disabled={reading || working}
						>{reading ? m.common_loading() : m.scratchpad_preview()}</Button
					>
				{/if}
			{/if}
		</div>
		<div class="flex flex-wrap items-center gap-2">
			{#if removing}
				<span class="text-sm">{m.scratchpad_confirm()}</span>
				<Button
					variant="destructive"
					size="sm"
					disabled={working || copy.saving || reading}
					onclick={() =>
						run(async () => {
							await copy.remove();
							return discard;
						})}>{m.common_delete()}</Button
				>
				<Button variant="ghost" size="sm" disabled={working} onclick={() => (removing = false)}
					>{m.common_cancel()}</Button
				>
			{:else}
				<Button variant="ghost" class="text-destructive" size="sm" onclick={() => (removing = true)}
					>{m.scratchpad_delete()}</Button
				>
				<Button size="sm" class="ms-auto" disabled={working || reading} onclick={done}
					>{m.scratchpad_save_note()}</Button
				>
			{/if}
		</div>
	{/if}
</section>
