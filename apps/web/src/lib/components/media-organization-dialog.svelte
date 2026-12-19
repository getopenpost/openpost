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
			else draft.name = '';
			input?.focus();
			await onChanged();
		} catch (cause) {
			if (!mediaTagMutationViewIsCurrent(view)) return;
			error = toUserMessage(
				cause,
				targetID ? m.media_tag_update_failed() : m.media_tag_create_failed()
			);
		} finally {
			if (view.sequence === mutationSequence) saving = false;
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

		{#if tags.length}
			<ul class="max-h-96 min-w-0 overflow-y-auto border-t pt-2">
				{#each tags as tag (tag.id)}
					<li
						class="flex min-h-11 items-center gap-2 rounded-lg ps-2 pe-1 hover:bg-muted/60 aria-current:bg-muted"
						aria-current={editing?.id === tag.id ? 'true' : undefined}
					>
						<ThemeIcon role="tag" class="size-4 shrink-0 text-muted-foreground" />
						<div class="min-w-0 flex-1">
							<p class="text-sm font-medium wrap-anywhere" dir="auto">
								{tag.name}
							</p>
							{#if tag.item_count > 0}
								<p class="text-xs text-muted-foreground">
									{m.media_tag_assets({ count: tag.item_count })}
								</p>
							{/if}
						</div>
						<Button
							variant="ghost"
							size="sm"
							disabled={saving}
							onclick={(event) => edit(tag, event.currentTarget)}
							aria-label={`${m.common_rename()} ${tag.name}`}
						>
							{m.common_rename()}
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							disabled={saving}
							class="text-muted-foreground hover:text-destructive"
							onclick={() => requestDelete(tag)}
							aria-label={m.templates_delete_named({ name: tag.name })}
						>
							<ThemeIcon role="delete" />
						</Button>
					</li>
				{/each}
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
