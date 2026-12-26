<script lang="ts">
	import { goto } from '$app/navigation';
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
		type CloudVideoProjectConflict,
		type CloudVideoProjectRevision
	} from '#lib/video-editor/cloud/project-repository.ts';
	import CloudRevisionDetails from './cloud-revision-details.svelte';
	import type { Project } from '#lib/video-editor/project/types.ts';

	let {
		open = $bindable(false),
		projectId,
		workspaceId,
		onreload
	}: {
		open?: boolean;
		projectId: string;
		workspaceId: string;
		onreload: () => Promise<void>;
	} = $props();

	let revisions = $state<CloudVideoProjectRevision<Project>[]>([]);
	let conflicts = $state<CloudVideoProjectConflict<Project>[]>([]);
	let checkpointName = $state('');
	let loading = $state(false);
	let working = $state(false);
	let error = $state('');
	let inspectedRevision = $state<number | null>(null);

	$effect(() => {
		if (!open) {
			inspectedRevision = null;
			return;
		}
		if (!projectId || !workspaceId) return;
		void load();
	});

	function repository(): CloudVideoProjectRepository<Project> {
		return new CloudVideoProjectRepository<Project>(workspaceId);
	}

	async function load(): Promise<void> {
		loading = true;
		error = '';
		try {
			[revisions, conflicts] = await Promise.all([
				repository().listRevisions(projectId),
				repository().listConflicts(projectId)
			]);
		} catch {
			error = m.video_editor_history_failed();
		} finally {
			loading = false;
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

	async function saveConflictCopy(conflict: CloudVideoProjectConflict<Project>): Promise<void> {
		if (working) return;
		working = true;
		error = '';
		try {
			const copyName = m.image_editor_layer_copy_name({ name: conflict.document.name });
			const copy = await repository().create(
				copyName,
				{
					...conflict.document,
					id: crypto.randomUUID(),
					name: copyName,
					createdAt: Date.now(),
					updatedAt: Date.now()
				},
				{ sourceProjectId: projectId }
			);
			await repository().resolveConflict(projectId, conflict.id, 'keep_current');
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

	function revisionLabel(revision: CloudVideoProjectRevision<Project>): string {
		return (
			revision.checkpointNames.join(', ') ||
			m.video_editor_history_autosave({ revision: String(revision.revision) })
		);
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="video-editor-theme flex max-h-[min(38rem,90dvh)] flex-col sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{m.common_version_history()}</Dialog.Title>
			<Dialog.Description>{m.video_editor_history_description()}</Dialog.Description>
		</Dialog.Header>

		<div class="-mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1 py-2">
			<div class="flex gap-2">
				<Input
					size="sm"
					class="min-w-0 flex-1"
					bind:value={checkpointName}
					placeholder={m.video_editor_checkpoint_placeholder()}
					aria-label={m.common_checkpoint_name()}
					onkeydown={(event) => {
						if (event.key === 'Enter') void createCheckpoint();
					}}
				/>
				<Button
					variant="outline"
					disabled={working || !checkpointName.trim()}
					onclick={() => void createCheckpoint()}
				>
					{m.common_create_checkpoint()}
				</Button>
			</div>

			{#if error}
				<InlineNotice tone="error" message={error} />
			{/if}

			{#if conflicts.length > 0}
				<section class="space-y-2" aria-labelledby="video-project-conflicts-heading">
					<h3 id="video-project-conflicts-heading" class="text-sm font-semibold">
						{m.video_editor_conflict_title()}
					</h3>
					<p class="text-xs text-muted-foreground">{m.video_editor_conflict_preserved()}</p>
					{#each conflicts as conflict (conflict.id)}
						<div class="rounded-lg border p-3">
							<p class="text-sm font-medium break-words">{conflict.document.name}</p>
							<p class="text-xs text-muted-foreground">
								{m.video_editor_conflict_saved_revision({
									revision: String(conflict.headRevision)
								})}
							</p>
							{#if conflict.origin !== 'unknown'}
								<p class="text-xs text-muted-foreground">
									{conflict.origin === 'this_browser'
										? m.video_editor_conflict_origin_this_browser()
										: m.video_editor_conflict_origin_another_device()} ·
									<code>{conflict.deviceId.slice(0, 8)}</code>
								</p>
							{/if}
							<details class="mt-2 text-sm">
								<summary
									class="cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
									>{m.common_details()}</summary
								>
								{#if conflict.deviceId}<p class="font-mono text-xs break-all">
										{conflict.deviceId}
									</p>{/if}
								{#if revisions[0]}<CloudRevisionDetails
										current={revisions[0].document}
										document={conflict.document}
									/>{/if}
							</details>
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
									onclick={() => void saveConflictCopy(conflict)}
									disabled={working}
								>
									{m.video_editor_conflict_save_copy()}
								</Button>
								<Button
									size="sm"
									variant="ghost"
									onclick={() => void keepCurrent(conflict.id)}
									disabled={working}
								>
									{m.video_editor_conflict_reload()}
								</Button>
							</div>
						</div>
					{/each}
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
									<div class="flex flex-wrap justify-end gap-1">
										{#each revision.checkpoints as checkpoint (checkpoint.id)}
											<Button
												size="sm"
												variant="ghost"
												aria-label={`${m.common_delete()} ${checkpoint.name}`}
												disabled={working}
												onclick={() => void deleteCheckpoint(checkpoint.id)}
											>
												{m.common_delete()}
												{#if revision.checkpoints.length > 1}{checkpoint.name}{/if}
											</Button>
										{/each}
										<Button
											size="sm"
											variant="ghost"
											aria-expanded={inspectedRevision === revision.revision}
											onclick={() =>
												(inspectedRevision =
													inspectedRevision === revision.revision ? null : revision.revision)}
											>{m.common_details()}</Button
										>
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
								{#if inspectedRevision === revision.revision && revisions[0]}
									<div class="mt-2">
										<CloudRevisionDetails
											current={revisions[0].document}
											document={revision.document}
										/>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</section>
		</div>

		<Dialog.Footer>
			<Button variant="outline" onclick={() => (open = false)}>{m.common_close()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
