<script lang="ts">
	import { tick } from 'svelte';
	import { queryClient } from '#lib/query/client.ts';
	import { linkPreviewQuery } from '#lib/query/link-previews.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		mediaMetadataQueryOptions,
		type ScratchpadItem,
		type VoiceProfile
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editInput, saveNote, postDraft, removeNote, type Input as NoteInput } from './client.ts';
	import { parseDate } from '@internationalized/date';

	let {
		item,
		notes,
		voices,
		plan,
		available,
		draft
	}: {
		item: ScratchpadItem;
		notes: ScratchpadItem[];
		voices: VoiceProfile[];
		plan: () => void;
		available: boolean;
		draft?: string;
	} = $props();

	let editing = $state<'note' | 'draft' | 'adapt' | 'delete'>();
	let form = $state<NoteInput>();
	let busy = $state(false);
	let error = $state('');
	let retryDraft = $state<ScratchpadItem>();
	const isSource = $derived(Boolean(item.source_url || item.source_excerpt || item.source_author));
	const source = $derived(
		item.source_url && URL.canParse(item.source_url)
			? new URL(item.source_url).hostname
			: item.source_url
	);
	const references = $derived(notes.filter((n) => item.reference_ids?.includes(n.id)));
	const metadata = createQuery(() =>
		mediaMetadataQueryOptions(mediaQueryAPI, item.workspace_id, item.media_ids ?? [])
	);
	const linked = $derived(Boolean(item.publication_id));
	const currentText = $derived(linked ? draft : item.draft_text);
	const candidates = $derived(
		notes.filter((n) => n.id !== item.id && !n.publication_id && (n.text || n.draft_text))
	);
	const date = $derived(
		item.planned_date
			? parseDate(item.planned_date).toDate('UTC').toLocaleDateString(getLocaleTag(), {
					weekday: 'short',
					day: 'numeric',
					month: 'short',
					timeZone: 'UTC'
				})
			: ''
	);
	function edit(mode: typeof editing) {
		error = '';
		retryDraft = undefined;
		editing = mode;
		form = mode ? editInput(item) : undefined;
		if (form && mode === 'draft' && !form.draft_text) form.draft_text = item.text;
		if (mode === 'draft' || mode === 'note')
			void tick().then(() => {
				const field = document.getElementById('scratch-' + item.id)?.querySelector('textarea');
				field?.focus({ preventScroll: true });
				field?.scrollIntoView({ block: 'center' });
			});
	}
	async function run(task: () => Promise<void>) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await task();
			edit(undefined);
		} catch (cause) {
			error = toUserMessage(cause, m.scratchpad_failed());
		} finally {
			busy = false;
		}
	}
	function save(input: NoteInput, handoff = false) {
		void run(async () => {
			const saved = retryDraft ?? (await saveNote(input, item.id));
			if (handoff) {
				retryDraft = saved;
				await postDraft(saved);
				showToast(m.scratchpad_saved_draft(), 'success');
			}
		});
	}
	function pair(note: ScratchpadItem) {
		const refs = Array.from(new Set([...(note.reference_ids ?? []), item.id]));
		void run(async () => {
			const saved = await saveNote({ ...editInput(note), reference_ids: refs }, note.id);
			if (available) write(saved, [item]);
			else showToast(m.scratchpad_draft_saved(), 'success');
		});
	}
	async function readLink() {
		if (!form?.source_url || busy) return;
		busy = true;
		error = '';
		try {
			const preview = await queryClient.query({
				...linkPreviewQuery(form.source_url),
				retry: false
			});
			const excerpt = [preview.title, preview.description].filter(Boolean).join('\n\n');
			if (!excerpt) error = m.scratchpad_preview_missing();
			else form.source_excerpt = excerpt.slice(0, 50000);
		} catch {
			error = m.scratchpad_preview_missing();
		} finally {
			busy = false;
		}
	}
	// Project just the structure. Third-party excerpts must never enter the
	// author's instructions, claims, voice samples or publishable text.
	function technique(text: string) {
		if (!text.trim()) return '';
		if (/^[^.!?]{1,200}[?？]/u.test(text)) return m.scratchpad_technique_question();
		if (/(^|\n)\s*(?:[-*•]|\d+[.)])\s/mu.test(text)) return m.scratchpad_technique_list();
		if (/\d/u.test(text)) return m.scratchpad_technique_number();
		if (text.includes('\n')) return m.scratchpad_technique_contrast();
		return m.scratchpad_technique_story();
	}
	function write(note: ScratchpadItem, sources: ScratchpadItem[]) {
		const example = sources.find((s) => s.source_excerpt) ?? note;
		const pattern = technique(example.source_excerpt);
		ideate.show({
			workspaceId: note.workspace_id,
			contextKey: 'scratchpad-' + note.id + '-' + note.revision,
			scratchpad: { item_id: note.id, expected_revision: note.revision },
			input: {
				workspace_id: note.workspace_id,
				idea: note.draft_text || note.text,
				account_ids: [],
				voice_profile_id: note.voice_profile_id || undefined,
				assets: (note.media_ids ?? [])
					.slice(0, 10)
					.map((media_id) => ({ media_id, role: 'context', may_publish: false })),
				direction: pattern ? { tone_adjustment: pattern } : undefined
			}
		});
	}
</script>

<article
	tabindex="-1"
	id={'scratch-' + item.id}
	draggable={!editing}
	ondragstart={(event) => {
		event.dataTransfer?.setData('application/x-openpost-note', item.id);
	}}
	class="group/item flex min-w-0 scroll-mb-28 flex-col gap-2.5 rounded-lg border border-border/70 bg-card p-3 text-card-foreground transition-colors hover:border-border focus:ring-2 focus:ring-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none"
>
	{#each metadata.data?.media ?? [] as asset (asset.id)}
		<MediaThumbnail
			item={{ ...asset, url: asset.url ?? '', mime_type: asset.mime_type ?? '' }}
			class="aspect-video max-h-56 w-full rounded-md object-cover"
		/>
	{/each}
	<div class="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
		<ThemeIcon role={isSource ? 'link' : currentText ? 'edit' : 'file'} class="size-4 shrink-0" />
		{#if item.source_url}
			<div class="grid min-w-0 gap-0.5">
				{#if item.source_author}<span class="truncate font-medium text-foreground" dir="auto"
						>{item.source_author}</span
					>{/if}
				<a
					class="min-w-0 truncate font-medium underline-offset-2 hover:underline"
					href={item.source_url}
					rel="noreferrer noopener"
					target="_blank">{source}</a
				>
			</div>
		{:else}<span
				>{currentText
					? m.activity_status_draft()
					: linked
						? m.common_open_post()
						: isSource
							? m.scratchpad_inspire()
							: m.feedback_category_idea()}</span
			>{/if}
		{#if item.source_author && !item.source_url}<span class="truncate" dir="auto"
				>{item.source_author}</span
			>{/if}
		<div class="ms-auto flex shrink-0 items-center gap-0.5">
			{#if !editing}<Button
					size="sm"
					class="px-1.5 text-xs"
					variant="ghost"
					aria-label={date || m.common_plan()}
					onclick={plan}
				>
					<ThemeIcon role="calendar" class="size-4" />{#if date}<span>{date}</span>{/if}
				</Button>{/if}
			{#if !editing}
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={m.scratchpad_edit()}
					onclick={() => edit('note')}><ThemeIcon role="edit" class="size-4" /></Button
				>
			{/if}
		</div>
	</div>
	{#if item.source_excerpt && editing !== 'note'}<blockquote
			class="line-clamp-6 wrap-anywhere whitespace-pre-wrap"
			dir="auto"
		>
			{item.source_excerpt}
		</blockquote>{/if}
	{#if item.text && editing !== 'note' && item.text !== currentText}
		<p
			class={[
				'line-clamp-6 wrap-anywhere whitespace-pre-wrap',
				currentText && 'text-sm text-muted-foreground'
			]}
			dir="auto"
		>
			{item.text}
		</p>
	{/if}
	{#each references as ref (ref.id)}
		<a
			href={'#scratch-' + ref.id}
			class="flex items-center gap-1 truncate text-sm text-muted-foreground hover:underline"
			><ThemeIcon role="link" class="size-3 shrink-0" /><span class="truncate"
				>{m.scratchpad_pair({
					source: ref.source_author || ref.source_url || ref.text || ref.source_excerpt
				})}</span
			></a
		>
	{/each}
	{#if currentText && editing !== 'draft'}<p
			class="line-clamp-6 wrap-anywhere whitespace-pre-wrap"
			dir="auto"
		>
			{currentText}
		</p>{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}
	{#if editing && form}
		<div class="grid min-w-0 gap-3 border-t pt-3">
			{#if editing === 'delete'}
				<p class="text-sm">{m.scratchpad_confirm()}</p>
				<Button
					variant="destructive"
					size="sm"
					disabled={busy}
					onclick={() =>
						run(async () => {
							await removeNote(item);
						})}>{m.common_delete()}</Button
				>
			{:else if editing === 'adapt'}
				<strong class="text-sm">{m.scratchpad_choose()}</strong>
				{#if item.source_url && !item.source_excerpt}<p class="text-sm text-muted-foreground">
						{m.scratchpad_blank_source()}
					</p>
					<Button
						variant="outline"
						size="sm"
						disabled={busy}
						onclick={() => {
							edit('note');
							void readLink();
						}}>{m.scratchpad_preview()}</Button
					>
				{:else if item.source_excerpt}<p class="text-sm text-muted-foreground">
						{technique(item.source_excerpt)}
					</p>{/if}
				{#each candidates as candidate (candidate.id)}
					<Button
						variant="outline"
						class="justify-start"
						disabled={busy}
						onclick={() => pair(candidate)}
						><span class="truncate" dir="auto">{candidate.draft_text || candidate.text}</span
						></Button
					>
				{/each}
				<Button size="sm" disabled={busy} onclick={() => edit('draft')}>{m.scratchpad_own()}</Button
				>
			{:else}
				{#if editing === 'note'}
					<Textarea
						bind:value={form.text}
						rows={3}
						disabled={busy}
						maxlength={50000}
						aria-label={m.scratchpad_note()}
						placeholder={m.scratchpad_note()}
					/>
					<Input
						bind:value={form.source_url}
						disabled={busy}
						type="url"
						aria-label={m.scratchpad_source()}
						placeholder={m.scratchpad_source()}
					/>
					{#if form.source_url && !form.source_excerpt}
						<Button size="sm" variant="outline" onclick={readLink} disabled={busy}
							>{m.scratchpad_preview()}</Button
						>
					{/if}
					{#if form.source_url || form.source_excerpt}
						<Input
							bind:value={form.source_author}
							disabled={busy}
							maxlength={500}
							aria-label={m.scratchpad_author()}
							placeholder={m.scratchpad_author()}
						/>
						<Textarea
							bind:value={form.source_excerpt}
							disabled={busy}
							rows={3}
							maxlength={50000}
							aria-label={m.scratchpad_quote()}
							placeholder={m.scratchpad_reference_hint()}
						/>
					{/if}
				{:else}
					<Textarea
						bind:value={form.draft_text}
						disabled={busy || !!retryDraft}
						rows={5}
						maxlength={50000}
						aria-label={m.scratchpad_draft()}
						placeholder={m.scratchpad_take()}
					/>
					<p class="text-xs text-muted-foreground">{m.scratchpad_publish_warning()}</p>
				{/if}
				{#if voices.length && !linked}
					<AppSelect
						bind:value={form.voice_profile_id}
						disabled={busy || !!retryDraft}
						ariaLabel={m.scratchpad_voice()}
						options={[
							{ value: '', label: m.ideate_voice_account_defaults() },
							...voices.map((v) => ({ value: v.id, label: v.name }))
						]}
					/>
				{/if}
				{@const data = form}
				<div class="flex flex-wrap gap-2">
					{#if !retryDraft}<Button
							variant={editing === 'draft' ? 'outline' : 'default'}
							size="sm"
							disabled={busy}
							onclick={() => save(data)}>{m.scratchpad_save_note()}</Button
						>{/if}
					{#if editing === 'draft'}<Button
							size="sm"
							disabled={busy || !data.draft_text?.trim()}
							onclick={() => save(data, true)}>{m.common_save_draft()}</Button
						>{/if}
				</div>
			{/if}
			<div class="flex items-center justify-between gap-2">
				{#if editing === 'note'}<Button
						size="sm"
						variant="ghost"
						class="text-destructive"
						disabled={busy}
						onclick={() => edit('delete')}
						><ThemeIcon role="delete" class="size-4" />{m.scratchpad_delete()}</Button
					>{/if}
				<Button
					class="ms-auto"
					variant="ghost"
					disabled={busy}
					size="sm"
					onclick={() => edit(undefined)}>{m.common_cancel()}</Button
				>
			</div>
		</div>
	{:else}
		<div class="mt-auto flex flex-wrap items-center justify-end gap-1">
			{#if item.publication_id}<Button
					variant="outline"
					size="sm"
					href={resolveAppPath('/publications/' + encodeURIComponent(item.publication_id))}
					>{m.common_open_post()}</Button
				>
			{:else}
				{#if available && (item.text || item.draft_text || item.media_ids?.length)}
					<Button
						class="me-auto px-1.5 text-muted-foreground"
						variant="ghost"
						size="sm"
						onclick={() => write(item, references)}
						><ThemeIcon role="sparkles" class="size-4" />{m.scratchpad_write()}</Button
					>
				{/if}
				{#if isSource && !item.draft_text}
					<Button variant="outline" size="sm" onclick={() => edit('adapt')}
						>{m.scratchpad_adapt()}</Button
					>
				{:else}<Button variant="outline" size="sm" onclick={() => edit('draft')}
						>{item.draft_text ? m.common_edit() : m.scratchpad_start()}</Button
					>{/if}
			{/if}
		</div>
	{/if}
</article>
