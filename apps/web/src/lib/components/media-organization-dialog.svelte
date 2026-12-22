<script lang="ts">
	import { tick } from 'svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import {
		createMediaTag,
		deleteMediaTag,
		updateMediaTag,
		type MediaTag
	} from '#lib/media-tags.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';

	let {
		open = $bindable(false),
		workspaceId,
		tags,
		onChanged,
		onNotify
	}: {
		open?: boolean;
		workspaceId: string;
		tags: MediaTag[];
		onChanged: () => void | Promise<void>;
		onNotify?: (message: string, tone?: 'neutral' | 'success' | 'error') => void;
	} = $props();

	let input = $state<HTMLInputElement | null>(null);
	let draft = $state({ name: '' });
	let editing = $state<{
		id: string;
		name: string;
		trigger: HTMLElement;
	} | null>(null);
	const form = $derived(editing ?? draft);
	/** A created tag that the refreshed list does not hold yet. */
	let arriving = $state('');
	/** The tag being typed, drawn in the list before it exists. */
	const ghost = $derived.by(() => {
		const name = arriving || (editing ? '' : draft.name.trim());
		return tags.some((tag) => tag.name === name) ? '' : name;
	});
	let saving = $state(false);
	let error = $state('');
	let pendingDelete = $state<MediaTag | null>(null);
	let deleteDialogOpen = $state(false);
	let mutationSequence = 0;

	interface MediaTagMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceId: string;
	}

	function captureMediaTagMutationView(): MediaTagMutationView {
		return {
			session: captureQueryMutationSession(),
			sequence: ++mutationSequence,
			workspaceId
		};
	}

	function mediaTagMutationViewIsCurrent(view: MediaTagMutationView): boolean {
		return (
			view.sequence === mutationSequence &&
			view.workspaceId === workspaceId &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	let formWorkspace: string | undefined;
	$effect(() => {
		if (formWorkspace === workspaceId) return;
		formWorkspace = workspaceId;
		mutationSequence++;
		draft.name = '';
		editing = null;
		error = '';
		saving = false;
		arriving = '';
		pendingDelete = null;
		deleteDialogOpen = false;
	});

	function cancelEdit(): void {
		editing?.trigger.focus();
		editing = null;
		error = '';
	}

	async function edit(tag: MediaTag, trigger: HTMLElement): Promise<void> {
		if (editing?.id !== tag.id) {
			editing = { id: tag.id, name: tag.name, trigger };
			error = '';
		}
		await tick();
		input?.focus();
		input?.select();
	}

	async function submit(): Promise<void> {
		const nextName = form.name.trim();
		if (saving || !nextName) return;
		const view = captureMediaTagMutationView();
		const targetID = editing?.id;
		saving = true;
		error = '';
		try {
			if (targetID) {
				await updateMediaTag(view.workspaceId, targetID, nextName);
				if (!mediaTagMutationViewIsCurrent(view)) return;
				onNotify?.(m.media_tag_updated(), 'success');
			} else {
				await createMediaTag(view.workspaceId, nextName);
				if (!mediaTagMutationViewIsCurrent(view)) return;
				onNotify?.(m.media_tag_created(), 'success');
			}
			if (targetID) editing = null;
			else {
				arriving = nextName;
				draft.name = '';
			}
			input?.focus();
			await onChanged();
		} catch (cause) {
			if (!mediaTagMutationViewIsCurrent(view)) return;
			error = toUserMessage(
				cause,
				targetID ? m.media_tag_update_failed() : m.media_tag_create_failed()
			);
		} finally {
			if (view.sequence === mutationSequence) {
				saving = false;
				arriving = '';
			}
		}
	}

	function requestDelete(tag: MediaTag): void {
		pendingDelete = tag;
		deleteDialogOpen = true;
	}

	async function confirmDelete(): Promise<DestructiveActionOutcome> {
		const target = pendingDelete;
		if (!target) return { ok: false };
		const view = captureMediaTagMutationView();
		await deleteMediaTag(view.workspaceId, target.id);
		if (!mediaTagMutationViewIsCurrent(view)) return { ok: false };
		if (editing?.id === target.id) {
			editing = null;
			error = '';
		}
		pendingDelete = null;
		await onChanged();
		if (!mediaTagMutationViewIsCurrent(view)) return { ok: false };
		onNotify?.(m.media_tag_deleted(), 'success');
		return { ok: true };
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="sm:max-w-lg"
		onEscapeKeydown={(event) => {
			if (!editing || deleteDialogOpen || saving) return;
			event.preventDefault();
			cancelEdit();
		}}
	>
		<Dialog.Header>
			<Dialog.Title>{m.media_manage_tags()}</Dialog.Title>
			<Dialog.Description>{m.media_tags_description()}</Dialog.Description>
		</Dialog.Header>

		<form
			class="grid min-w-0 gap-2"
			onsubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<div class="flex flex-wrap items-end gap-2">
				<label class="grid min-w-0 flex-[1_1_9rem] gap-1.5 text-sm font-medium">
					<span>{editing ? m.media_rename_tag() : m.media_new_tag()}</span>
					<Input
						bind:ref={input}
						bind:value={form.name}
						readonly={saving}
						maxlength={64}
						placeholder={m.media_tag_name()}
					/>
				</label>
				<div class="ms-auto flex flex-wrap justify-end gap-2">
					{#if editing}
						<Button type="button" variant="outline" onclick={cancelEdit} disabled={saving}
							>{m.common_cancel()}</Button
						>
					{/if}
					<Button type="submit" disabled={saving || !form.name.trim()}>
						{#if saving}<ProtectedIcon
								icon="loading"
								class="animate-spin motion-reduce:animate-none"
							/>{/if}
						{editing ? m.common_rename() : m.media_create_tag()}
					</Button>
				</div>
			</div>
			{#if error}<InlineNotice tone="error" size="compact" message={error} />{/if}
		</form>

		{#if tags.length || ghost}
			<ul class="flex max-h-96 min-w-0 flex-wrap content-start gap-2 overflow-y-auto border-t pt-4">
				{#each tags as tag (tag.id)}
					<li class="tag" aria-current={editing?.id === tag.id ? 'true' : undefined}>
						<button
							type="button"
							class="flex min-w-0 items-center gap-2 rounded-s-full ps-3 pe-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
							disabled={saving}
							onclick={(event) => edit(tag, event.currentTarget)}
							aria-label={`${m.common_rename()} ${tag.name}`}
							title={m.common_rename()}
						>
							<span class="text-sm font-medium wrap-anywhere" dir="auto">
								{editing?.id === tag.id ? editing.name || tag.name : tag.name}
							</span>
							{#if tag.item_count > 0}
								<span class="shrink-0 text-xs text-muted-foreground">
									{m.media_tag_assets({ count: tag.item_count })}
								</span>
							{/if}
						</button>
						<button
							type="button"
							class="grid w-8 shrink-0 place-items-center rounded-e-full text-muted-foreground outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [@media(pointer:coarse)]:w-11"
							disabled={saving}
							onclick={() => requestDelete(tag)}
							aria-label={m.templates_delete_named({ name: tag.name })}
						>
							<ThemeIcon role="close" class="size-3.5" />
						</button>
					</li>
				{/each}
				{#if ghost}
					<li class="tag ghost px-3 text-sm font-medium" aria-hidden="true">
						<bdi class="self-center wrap-anywhere">{ghost}</bdi>
					</li>
				{/if}
			</ul>
		{:else}
			<p class="border-t pt-4 text-center text-sm text-muted-foreground">
				{m.media_no_tags()}
			</p>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={m.media_delete_tag_title()}
	description={m.media_delete_tag_body({ name: pendingDelete?.name ?? '' })}
	onConfirm={confirmDelete}
/>

<style>
	.tag {
		display: flex;
		max-width: 100%;
		min-height: 2.25rem;
		border: 1px solid var(--border);
		border-radius: 1.125rem;
		background: var(--card);
		transition:
			opacity 160ms,
			scale 260ms cubic-bezier(0.34, 1.4, 0.64, 1),
			background-color 160ms,
			border-color 160ms;
		@starting-style {
			opacity: 0;
			scale: 0.86;
		}
	}
	.tag:not(.ghost):hover {
		background: var(--card-hover);
	}
	.tag[aria-current] {
		border-color: var(--ring);
	}
	.ghost {
		border-style: dashed;
		background: transparent;
		color: var(--muted-foreground);
	}
	@media (pointer: coarse) {
		.tag {
			min-height: 2.75rem;
			border-radius: 1.375rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.tag {
			@starting-style {
				scale: 1;
			}
		}
	}
</style>
