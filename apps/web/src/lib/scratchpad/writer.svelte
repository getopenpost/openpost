<script lang="ts">
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { onMount, onDestroy, untrack } from 'svelte';
	import type { ScratchpadItem } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { queryClient } from '#lib/query/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { ownPath } from '#lib/leave-app.ts';
	import { saveNote } from './client.ts';
	import { isInspiration } from './plan.ts';
	import { workingCopy } from './working-copy.svelte.ts';
	import { insertIntoField } from '#lib/voice-note/insert-text.ts';
	import VoiceNote from '#lib/voice-note/voice-note.svelte';

	let {
		item,
		owner,
		mode,
		close,
		write
	}: {
		item: ScratchpadItem;
		owner: string;
		/** `adapt` answers someone else's words; `note` edits the note itself. */
		mode: 'note' | 'adapt';
		close: () => void;
		/** Opens a saved note as a new post. */
		write: (note: ScratchpadItem) => void;
	} = $props();
	const copy = untrack(() => workingCopy(item, owner));
	const form = copy.form;
	const initial = untrack(() => item);
	const reference = $derived(isInspiration(item));
	let root: HTMLElement;
	let working = $state(false);
	let reading = $state(false);
	let removing = $state(false);
	let error = $state('');
	let response = $state('');
	let editingExcerpt = $state(false);
	let noteField = $state<HTMLTextAreaElement | null>(null);
	let responseField = $state<HTMLTextAreaElement | null>(null);
	const controller = new AbortController();
	const adapting = untrack(() => mode === 'adapt');
	const responseKey = 'openpost:reply:' + untrack(() => owner) + ':' + initial.id;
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
		const field =
			root.querySelector<HTMLElement>('[data-post-text]') ?? root.querySelector('textarea');
		field?.focus({ preventScroll: true });
		root.scrollIntoView({ block: 'start' });
		return workspaceCtx.registerWorkspaceSwitchGuard(finish);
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
		if (navigation.shallow || (!copy.dirty && !working)) return;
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
			else void goto(ownPath(target));
		};
		if (!working) void copy.flush().then((saved) => settleNavigation(Boolean(saved)));
	});
	export async function finish() {
		if (working || reading) return false;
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
			if (!controller.signal.aborted) error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			requestedNavigation = undefined;
			working = false;
		}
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
	/** Saves the answer as a note of its own, tied to its source, and starts the post from it. */
	function answer() {
		void run(async () => {
			if (!(await copy.flush())) return;
			const saved = await saveNote({
				workspace_id: initial.workspace_id,
				text: response.trim(),
				reference_ids: [initial.id]
			});
			if (controller.signal.aborted) return;
			cacheResponse('');
			return () => leaveFor(saved);
		});
	}
	function writePost() {
		void run(async () => {
			const saved = await copy.flush();
			if (!saved || controller.signal.aborted) return;
			return () => leaveFor(saved);
		});
	}
	function leaveFor(note: ScratchpadItem) {
		close();
		// Someone who already left for another page goes there instead.
		if (!requestedNavigation) write(note);
	}
	function discard() {
		copy.discard();
		close();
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
			!e.defaultPrevented
		) {
			e.stopPropagation();
			void done();
		}
	}}
/>

{#snippet microphone(field: HTMLTextAreaElement | null, saved: boolean)}
	<VoiceNote
		name={`note:${item.id}:${mode}`}
		class="-ms-2"
		disabled={working}
		{saved}
		insert={(text) => insertIntoField(field, text)}
	/>
{/snippet}

<section
	class={[
		'w-full min-w-0 scroll-mt-20 space-y-4 rounded-xl border bg-card p-4 text-card-foreground sm:p-5',
		!adapting && 'max-w-2xl'
	]}
	bind:this={root}
	aria-label={adapting ? m.scratchpad_start() : m.scratchpad_edit()}
>
	<div class="flex flex-wrap items-center gap-2">
		<h2 class="text-sm font-medium">
			{adapting ? m.scratchpad_start() : m.scratchpad_edit()}
		</h2>
		<span class="ms-auto text-xs text-muted-foreground" aria-live="polite">
			{copy.saving
				? m.common_saving()
				: copy.dirty
					? copy.local
						? m.image_editor_public_saved_device()
						: m.templates_unsaved()
					: m.image_editor_saved()}
		</span>
		<Button
			size="icon-sm"
			variant="ghost"
			aria-label={m.common_close()}
			disabled={working || reading}
			onclick={done}
		>
			<ThemeIcon role="close" class="size-4" />
		</Button>
	</div>
	{#if copy.error}
		<InlineNotice tone="error" message={copy.error}>
			{#snippet actions()}
				<Button
					size="sm"
					variant="ghost"
					disabled={working || copy.saving}
					onclick={() => (copy.conflicted ? copy.keep() : copy.flush())}
				>
					{copy.conflicted ? m.create_work_keep_mine() : m.common_retry()}
				</Button>
				<Button size="sm" variant="ghost" onclick={discard} disabled={working || copy.saving}>
					{copy.conflicted ? m.create_work_use_other() : m.create_work_revert()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if adapting}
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
					{#if !form.source_excerpt}
						<p>{m.scratchpad_blank_source()}</p>
						{#if form.source_url}
							<Button
								size="sm"
								class="justify-self-start"
								variant="outline"
								onclick={readLink}
								disabled={reading || working}
							>
								{reading ? m.common_loading() : m.scratchpad_preview()}
							</Button>
						{/if}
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
					bind:ref={responseField}
					oninput={(e) => cacheResponse(e.currentTarget.value)}
					maxlength={50000}
					disabled={working}
				/>
				<div class="flex items-center">
					{@render microphone(responseField, !response)}
					<Button
						size="sm"
						class="ms-auto"
						disabled={working || reading || !response.trim()}
						onclick={answer}
					>
						{m.compose_ai_continue()}
					</Button>
				</div>
			</div>
		</div>
	{:else}
		<div class="grid min-w-0 gap-3">
			<Textarea
				aria-label={m.scratchpad_note()}
				dir="auto"
				class="text-base/relaxed"
				placeholder={m.scratchpad_note()}
				maxlength={50000}
				rows={4}
				disabled={working}
				bind:value={form.text}
				bind:ref={noteField}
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
					<Button size="sm" variant="outline" onclick={readLink} disabled={reading || working}>
						{reading ? m.common_loading() : m.scratchpad_preview()}
					</Button>
				{/if}
			{/if}
		</div>
		<div class="flex flex-wrap items-center gap-2">
			{@render microphone(noteField, !copy.dirty)}
			<Button
				variant="ghost"
				class="text-destructive"
				size="sm"
				disabled={working || reading}
				onclick={() => (removing = true)}
			>
				{m.scratchpad_delete()}
			</Button>
			<div class="ms-auto flex gap-2">
				{#if !item.publication_id && !reference && form.text?.trim()}
					<Button size="sm" variant="outline" disabled={working || reading} onclick={writePost}>
						{m.scratchpad_start()}
					</Button>
				{/if}
				<Button size="sm" disabled={working || reading} onclick={done}>
					{m.scratchpad_save_note()}
				</Button>
			</div>
		</div>
	{/if}
</section>

<DestructiveConfirmDialog
	bind:open={removing}
	title={m.scratchpad_delete_title()}
	description={m.scratchpad_confirm()}
	onConfirm={async () => {
		await run(async () => {
			await copy.remove();
			return discard;
		});
		return error ? { ok: false, message: error } : { ok: true };
	}}
/>
