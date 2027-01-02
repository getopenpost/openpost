<script lang="ts">
	import { goto } from '$app/navigation';
	import { showToast } from '#lib/toast.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import { formatRecordTime } from '#lib/relative-time.ts';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import {
		CloudVideoProjectRepository,
		CloudProjectSourceUploadsPendingError,
		CloudProjectSourceMissingError,
		type CloudVideoProjectConflict,
		type CloudVideoProjectRevision
	} from '#lib/video-editor/cloud/project-repository.ts';
	import CloudRevisionDetails from './cloud-revision-details.svelte';
	import type { Project } from '#lib/video-editor/project/types.ts';

	type HistoryEntry = CloudVideoProjectRevision | CloudVideoProjectConflict;

	let {
		open = $bindable(false),
		projectId,
		workspaceId,
		localCopy = null,
		onreload
	}: {
		open?: boolean;
		projectId: string;
		workspaceId: string;
		localCopy?: Project | null;
		onreload: () => Promise<void>;
	} = $props();

	let revisions = $state<CloudVideoProjectRevision[]>([]);
	let conflicts = $state<CloudVideoProjectConflict[]>([]);
	let checkpointName = $state('');
	let loading = $state(false);
	let working = $state(false);
	let error = $state('');
	let revisionCursor = $state('');
	let conflictCursor = $state('');
	let inspected = $state.raw<HistoryEntry | null>(null);
	let comparison = $state.raw<Promise<[Project, Project]> | null>(null);
	const head = $derived(revisions[0]?.revision);
	let generation = 0;

	$effect(() => {
		if (!open || !projectId || !workspaceId) return;
		void load();
		return () => {
			generation++;
			inspected = null;
			revisions = [];
			conflicts = [];
			revisionCursor = '';
			conflictCursor = '';
		};
	});

	$effect(() => {
		if (!open || inspected === null || !head) {
			comparison = null;
			return;
		}
		const controller = new AbortController();
		const repo = repository();
		const current = repo.revisionDocument(projectId, head, controller.signal);
		const selected =
			'headRevision' in inspected
				? repo.conflictDocument(projectId, inspected.id, controller.signal)
				: inspected.revision === head
					? current
					: repo.revisionDocument(projectId, inspected.revision, controller.signal);
		comparison = Promise.all([current, selected]);
		return () => controller.abort();
	});

	function repository(): CloudVideoProjectRepository<Project> {
		return new CloudVideoProjectRepository<Project>(workspaceId);
	}

	async function load(more?: 'revisions' | 'conflicts'): Promise<void> {
		const request = ++generation;
		if (!more) inspected = null;
		loading = true;
		error = '';
		const repo = repository();
		try {
			const [history, branches] = await Promise.all([
				more === 'conflicts' ? null : repo.listRevisions(projectId, more ? revisionCursor : ''),
				more === 'revisions' ? null : repo.listConflicts(projectId, more ? conflictCursor : '')
			]);
			if (request !== generation) return;
			if (history) {
				revisions = more ? [...revisions, ...history.items] : history.items;
				revisionCursor = history.nextCursor;
			}
			if (branches) {
				conflicts = more ? [...conflicts, ...branches.items] : branches.items;
				conflictCursor = branches.nextCursor;
			}
		} catch {
			if (request === generation) error = m.video_editor_history_failed();
		} finally {
			if (request === generation) loading = false;
		}
	}

	async function createCheckpoint(): Promise<void> {
		const name = checkpointName.trim();
		if (!name || working) return;
		working = true;
		error = '';
		try {
			await repository().createCheckpoint(projectId, name);
			checkpointName = '';
			await load();
		} catch {
			error = m.video_editor_checkpoint_failed();
		} finally {
			working = false;
		}
	}

	async function restoreRevision(revision: number): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			await repository().restoreRevision(projectId, revision);
			await onreload();
			await load();
		} catch {
			error = m.video_editor_restore_failed();
		} finally {
			working = false;
		}
	}

	async function deleteCheckpoint(checkpointId: string): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			await repository().deleteCheckpoint(projectId, checkpointId);
			await load();
		} catch {
			error = m.video_editor_checkpoint_failed();
		} finally {
			working = false;
		}
	}

	async function keepCurrent(conflictId: string): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			await repository().resolveConflict(projectId, conflictId, 'keep_current');
			await onreload();
			await load();
		} catch {
			error = m.video_editor_restore_failed();
		} finally {
			working = false;
		}
	}

	async function useConflict(conflictId: string): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			await repository().resolveConflict(projectId, conflictId, 'use_conflict');
			await onreload();
			await load();
		} catch {
			error = m.video_editor_restore_failed();
		} finally {
			working = false;
		}
	}

	async function saveConflictCopy(conflict?: CloudVideoProjectConflict): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			const repo = repository();
			const sourceProjectId = projectId;
			const document = conflict
				? await repo.conflictDocument(sourceProjectId, conflict.id, new AbortController().signal)
				: localCopy;
			if (!document) return;
			const copyName = m.image_editor_layer_copy_name({ name: document.name });
			const draft = {
				...document,
				id: crypto.randomUUID(),
				name: copyName,
				createdAt: Date.now(),
				updatedAt: Date.now()
			};
			const copy = await repo.create(copyName, draft, { sourceProjectId }).catch(async (cause) => {
				if (conflict || !(cause instanceof CloudProjectSourceMissingError)) throw cause;
				// A deleted source has no media links to copy. Preserve the open timeline for relinking.
				const recovered = await repo.create(copyName, draft);
				if (draft.timeline?.items.length)
					showToast(m.video_editor_media_recovery_description(), 'warning');
				return recovered;
			});
			if (conflict) await repo.resolveConflict(sourceProjectId, conflict.id, 'keep_current');
			await onreload();
			open = false;
			await goto(resolveAppPath(`/video-editor/${copy.id}?storage=cloud`));
		} catch (cause) {
			error =
				cause instanceof CloudProjectSourceUploadsPendingError
					? m.video_editor_conflict_copy_uploads_pending()
					: m.video_editor_restore_failed();
		} finally {
			working = false;
		}
	}

	function reveal(node: HTMLElement): void {
		node.scrollIntoView({ block: 'nearest' });
	}

	function revisionLabel(revision: CloudVideoProjectRevision): string {
		return (
			revision.checkpointNames.join(', ') ||
			m.video_editor_history_autosave({ revision: String(revision.revision) })
		);
	}
</script>

{#snippet details(entry: HistoryEntry)}
	<Button
		size="sm"
		variant="ghost"
		aria-expanded={inspected === entry}
		onclick={() => (inspected = inspected === entry ? null : entry)}
	>
		{m.common_details()}
	</Button>
{/snippet}

{#snippet preview(entry: HistoryEntry, deviceId = '')}
	{#if inspected === entry}
		<div class="mt-2">
			{#if deviceId}<p class="font-mono text-xs break-all">{deviceId}</p>{/if}
			{#if comparison}
				{#await comparison}
					<SectionLoading rows={2} height="h-8" />
				{:then [current, document]}
					<div {@attach reveal}>
						<CloudRevisionDetails {current} {document} />
					</div>
				{:catch}
					<div {@attach reveal}>
						<InlineNotice tone="error" message={m.video_editor_history_failed()} />
					</div>
				{/await}
			{/if}
		</div>
	{/if}
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content class="video-editor-theme flex max-h-[min(38rem,90dvh)] flex-col sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{m.common_version_history()}</Dialog.Title>
			<Dialog.Description>{m.video_editor_history_description()}</Dialog.Description>
		</Dialog.Header>

		<div class="-mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1 py-2">
			<div class="flex flex-wrap gap-2">
				<Input
					size="sm"
					class="min-w-0 flex-[1_1_10rem]"
					bind:value={checkpointName}
					placeholder={m.video_editor_checkpoint_placeholder()}
					aria-label={m.common_checkpoint_name()}
					onkeydown={(event) => {
						if (event.key === 'Enter') void createCheckpoint();
					}}
				/>
				<Button
					variant="outline"
					multiline
					disabled={working || !checkpointName.trim()}
					onclick={() => void createCheckpoint()}
				>
					{m.common_create_checkpoint()}
				</Button>
			</div>

			{#if error}
				<div {@attach reveal}>
					<InlineNotice tone="error" message={error} />
				</div>
			{/if}

			{#if localCopy}
				<section class="space-y-2">
					<h3 class="text-sm font-semibold">{m.video_editor_project_update_failed()}</h3>
					<p class="text-sm break-words" dir="auto">{localCopy.name}</p>
					<Button multiline disabled={working} onclick={() => void saveConflictCopy()}>
						{m.video_editor_conflict_save_copy()}
					</Button>
				</section>
			{/if}

			{#if conflicts.length > 0}
				<section class="space-y-2" aria-labelledby="video-project-conflicts-heading">
					<h3 id="video-project-conflicts-heading" class="text-sm font-semibold">
						{m.video_editor_conflict_title()}
					</h3>
					<p class="text-xs text-muted-foreground">{m.video_editor_conflict_preserved()}</p>
					{#each conflicts as conflict (conflict.id)}
						<div class="rounded-lg border p-3">
							<p class="text-sm font-medium break-words">
								{m.video_editor_conflict_saved_revision({
									revision: String(conflict.headRevision)
								})}
							</p>
							{#if conflict.origin !== 'unknown'}
								<p class="text-xs text-muted-foreground">
									{conflict.origin === 'this_browser'
										? m.video_editor_conflict_origin_this_browser()
										: m.video_editor_conflict_origin_another_device()}
									·
									<code>{conflict.deviceId.slice(0, 8)}</code>
								</p>
							{/if}
							{@render details(conflict)}
							{@render preview(conflict, conflict.deviceId)}
							<p class="mt-1 text-xs text-muted-foreground">
								{formatRecordTime(conflict.createdAt)}
							</p>
							<div class="mt-3 flex flex-wrap gap-2">
								<Button size="sm" onclick={() => void useConflict(conflict.id)} disabled={working}>
									{m.common_restore()}
								</Button>
								<Button
									size="sm"
									variant="outline"
									multiline
									onclick={() => void saveConflictCopy(conflict)}
									disabled={working}
								>
									{m.video_editor_conflict_save_copy()}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									multiline
									onclick={() => void keepCurrent(conflict.id)}
									disabled={working}
								>
									{m.video_editor_conflict_reload()}
								</Button>
							</div>
						</div>
					{/each}
					{#if conflictCursor}
						<Button
							variant="outline"
							disabled={loading || working}
							onclick={() => void load('conflicts')}
						>
							{m.common_load_more()}
						</Button>
					{/if}
				</section>
			{/if}

			<section aria-label={m.common_version_history()}>
				{#if loading && revisions.length === 0}
					<SectionLoading rows={4} height="h-14" />
				{:else if revisions.length === 0 && !error}
					<p class="text-sm text-muted-foreground">{m.video_editor_history_empty()}</p>
				{:else}
					<ul class="divide-y divide-border border-y border-border">
						{#each revisions as revision, index (revision.revision)}
							<li class="py-2.5">
								<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
									<div class="min-w-40 flex-1">
										<p class="flex min-w-0 items-center gap-2 text-sm font-medium">
											<span class="truncate" dir="auto">{revisionLabel(revision)}</span>
											{#if index === 0}<Badge>{m.settings_current()}</Badge>{/if}
										</p>
										<p class="text-xs text-muted-foreground tabular-nums">
											{formatRecordTime(revision.createdAt)}
										</p>
									</div>
									<div class="flex min-w-0 flex-wrap justify-end gap-1">
										{#each revision.checkpoints as checkpoint (checkpoint.id)}
											<Button
												size="sm"
												variant="ghost"
												multiline
												aria-label={`${m.common_delete()} ${checkpoint.name}`}
												disabled={working}
												onclick={() => void deleteCheckpoint(checkpoint.id)}
											>
												{m.common_delete()}
												{#if revision.checkpoints.length > 1}{checkpoint.name}{/if}
											</Button>
										{/each}
										{@render details(revision)}
										{#if index > 0}
											<Button
												size="sm"
												variant="outline"
												disabled={working}
												onclick={() => void restoreRevision(revision.revision)}
											>
												{m.common_restore()}
											</Button>
										{/if}
									</div>
								</div>
								{@render preview(revision)}
							</li>
						{/each}
					</ul>
					{#if revisionCursor}
						<Button
							class="mt-2"
							variant="outline"
							disabled={loading || working}
							onclick={() => void load('revisions')}
						>
							{m.common_load_more()}
						</Button>
					{/if}
				{/if}
			</section>
		</div>

		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
