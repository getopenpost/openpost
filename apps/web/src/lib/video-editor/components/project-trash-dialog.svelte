<script lang="ts" module>
	import type { ProjectStorage } from '#lib/video-editor/project/project-list.ts';

	export interface TrashedProject {
		id: string;
		storage: ProjectStorage;
		name: string;
		/** Milliseconds since the epoch. */
		deletedAt: number;
	}
</script>

<script lang="ts">
	/** Trash for both storages. Restoring is instant; deleting forever (local only) asks first. */
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { formatRelativeTime } from '#lib/video-editor/project/project-list.ts';

	let {
		open = $bindable(false),
		entries,
		busyKey,
		onrestore,
		onpurge,
		onemptytrash
	}: {
		open?: boolean;
		entries: TrashedProject[];
		busyKey: string | null;
		onrestore: (entry: TrashedProject) => Promise<void>;
		onpurge: (entry: TrashedProject) => Promise<void>;
		onemptytrash: () => Promise<void>;
	} = $props();

	const locale = getLocaleTag();
	let pendingPurge = $state<TrashedProject | 'all' | null>(null);
	let confirmOpen = $state(false);
	const localCount = $derived(entries.filter((entry) => entry.storage === 'local').length);

	function confirmPurge(target: TrashedProject | 'all'): void {
		pendingPurge = target;
		confirmOpen = true;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme w-[calc(100%_-_2rem)] max-w-[560px] border-border bg-popover text-popover-foreground sm:max-w-[560px]"
	>
		<Dialog.Header>
			<Dialog.Title>{m.video_editor_project_trash_title()}</Dialog.Title>
			<Dialog.Description>{m.video_editor_project_trash_retention()}</Dialog.Description>
		</Dialog.Header>
		<ul class="max-h-[60vh] divide-y divide-[var(--video-editor-border)] overflow-y-auto">
			{#each entries as entry (`${entry.storage}:${entry.id}`)}
				{@const key = `${entry.storage}:${entry.id}`}
				<li class="flex items-center gap-3 py-2">
					<div class="min-w-0 flex-1">
						<p class="truncate text-sm font-medium"><bdi>{entry.name}</bdi></p>
						<p class="text-xs text-[var(--video-editor-muted)]">
							{entry.storage === 'local'
								? m.video_editor_storage_device()
								: m.video_editor_storage_badge_cloud()} · {formatRelativeTime(
								entry.deletedAt,
								Date.now(),
								locale
							)}
						</p>
					</div>
					<Button
						variant="outline"
						size="sm"
						disabled={busyKey !== null}
						aria-busy={busyKey === key}
						onclick={() => void onrestore(entry)}
					>
						{#if busyKey === key}<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>{/if}
						{m.video_editor_project_restore()}
					</Button>
					{#if entry.storage === 'local'}
						<Button
							variant="ghost"
							size="sm"
							class="text-destructive hover:text-destructive"
							disabled={busyKey !== null}
							onclick={() => confirmPurge(entry)}
						>
							{m.video_editor_project_delete_forever()}
						</Button>
					{/if}
				</li>
			{/each}
		</ul>
		{#if localCount > 0}
			<Dialog.Footer>
				<Button
					variant="ghost"
					class="text-destructive hover:text-destructive"
					disabled={busyKey !== null}
					onclick={() => confirmPurge('all')}
				>
					{m.video_editor_project_empty_trash()}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<DestructiveConfirmDialog
	bind:open={confirmOpen}
	title={pendingPurge === 'all'
		? m.video_editor_project_empty_trash()
		: m.video_editor_project_delete_forever()}
	description={pendingPurge === 'all'
		? m.video_editor_project_empty_trash_body({ count: localCount })
		: m.video_editor_project_delete_forever_body({
				name: pendingPurge?.name ?? ''
			})}
	confirmLabel={pendingPurge === 'all'
		? m.video_editor_project_empty_trash()
		: m.video_editor_project_delete_forever()}
	onConfirm={async () => {
		if (pendingPurge === 'all') await onemptytrash();
		else if (pendingPurge) await onpurge(pendingPurge);
		pendingPurge = null;
		return { ok: true };
	}}
/>
