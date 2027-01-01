<!--
	The header's Export control: the primary Export button, a progress pill
	while exports run, and one popover with the queue and previous exports.
	Finished exports announce which path ran and offer Download, Use in a post
	and Open. The export dialog loads on first use.
-->
<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { onMount, untrack } from 'svelte';
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import * as Popover from '@openpost/ui/components/popover';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { showCustomToast, showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { ownPath } from '#lib/leave-app.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { LazyDialog } from '#lib/video-editor/shell/lazy-dialog.svelte.ts';
	import { renderQueueRunner } from '../../export/render-queue-runner';
	import { renderQueueStore, type RenderQueueJob } from '../../export/render-queue-store';
	import RenderQueueController from '../render-queue-controller.svelte';
	import RenderProgress from '../render-progress.svelte';
	import SavedExportsPanel from '../saved-exports-panel.svelte';
	import CheckVideoSection from '../export/check-video-section.svelte';
	import ExportDoneToast from '../export/export-done-toast.svelte';
	import LazyDialogFallback from './lazy-dialog-fallback.svelte';
	import { downloadSavedExport, openSavedExport, postSavedExport } from '../export/export-actions';
	import { jobPathText, jobSettingsText, jobStatusText } from '../export/export-job-text';

	const shell = getEditorShell();
	const { dialogs } = shell;
	const project = $derived(shell.env.project);
	const renderProject = $derived(shell.renderTarget);

	let exportDialog = $state<{
		openExportDialog(intent: 'download' | 'post'): void;
		closeExportDialog(): void;
	}>();
	let handledExportRequest = $state(0);
	let handledCloseRequest = 0;
	const exportDialogPart = new LazyDialog(
		() => import('../export/export-dialog.svelte'),
		() => dialogs.exportRequest > handledExportRequest,
		{
			close: () => {
				handledExportRequest = dialogs.exportRequest;
			}
		}
	);
	// Opening another editor dialog closes this one (or cancels a pending load).
	$effect(() => {
		const request = dialogs.exportCloseRequest;
		if (request === handledCloseRequest) return;
		handledCloseRequest = request;
		if (!exportDialog) {
			handledExportRequest = dialogs.exportRequest;
			return;
		}
		untrack(() => exportDialog?.closeExportDialog());
	});
	// The dialog module loads on the first request; open it once it has mounted.
	$effect(() => {
		const request = dialogs.exportRequest;
		const dialog = exportDialog;
		if (!dialog || request === handledExportRequest) return;
		handledExportRequest = request;
		untrack(() => dialog.openExportDialog(dialogs.exportIntent));
	});

	let popoverOpen = $state(false);
	let unseenFailure = $state(false);
	let postingPath = $state('');
	const jobs = $derived($renderQueueStore.jobs);
	const rendering = $derived(jobs.find((job) => job.status === 'rendering'));
	const waiting = $derived(jobs.filter((job) => job.status === 'queued').length);
	const queueRows = $derived(jobs.filter((job) => job.status !== 'completed'));
	// Finished renders appear under previous exports; only failed or cancelled jobs stay listed.
	const finished = $derived(
		jobs.some((job) => job.status === 'failed' || job.status === 'cancelled')
	);
	const workspaceId = $derived(shell.env.workspaceId);

	$effect(() => {
		if (popoverOpen) unseenFailure = false;
	});

	function openComposer(mediaId: string): void {
		if (workspaceId) void goto(ownPath(shell.composerMediaHref(workspaceId, mediaId)));
	}

	// The person asked for a post: the way there stays until they take it or dismiss it.
	function announcePosted(name: string, mediaId: string): void {
		showToast(m.video_editor_export_posted({ name }), 'success', {
			actionLabel: m.video_editor_open_composer(),
			onAction: () => openComposer(mediaId),
			duration: Number.POSITIVE_INFINITY
		});
	}

	async function useInPost(savedPath: string, name: string): Promise<void> {
		if (!workspaceId || postingPath) return;
		postingPath = savedPath;
		try {
			announcePosted(name, await postSavedExport(savedPath, workspaceId));
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_send_failed()), 'error');
		} finally {
			postingPath = '';
		}
	}

	function guarded(action: () => Promise<void>): () => void {
		return () =>
			void action().catch((error) =>
				showToast(toUserMessage(error, m.video_editor_saved_exports_download_failed()), 'error')
			);
	}

	function isFile(job: RenderQueueJob): job is RenderQueueJob & { savedPath: string } {
		return (
			Boolean(job.savedPath) &&
			!/\.zip$/iu.test(job.savedPath ?? '') &&
			job.settings.format.indexOf('sequence') < 0
		);
	}

	function announce(job: RenderQueueJob): void {
		const name = job.outputLabel ?? job.name;
		if (job.mediaId) {
			announcePosted(name, job.mediaId);
			return;
		}
		const savedPath = job.savedPath ?? undefined;
		showCustomToast(
			ExportDoneToast,
			{
				toastId: crypto.randomUUID(),
				title: m.video_editor_export_done({ name }),
				detail: jobPathText(job),
				ondownload: savedPath ? guarded(() => downloadSavedExport(savedPath)) : undefined,
				onopen: isFile(job) ? guarded(() => openSavedExport(job.savedPath)) : undefined,
				onpost: isFile(job) && workspaceId ? () => void useInPost(job.savedPath, name) : undefined
			},
			{ duration: 12_000 }
		);
	}

	// Export dialog loads on pointerenter/focus of the Export button or on first click,
	// avoiding ~1 MB of export/mediabunny downloads during cold editor startup.

	onMount(() => {
		const statuses = new Map(get(renderQueueStore).jobs.map((job) => [job.id, job.status]));
		return renderQueueStore.subscribe((state) => {
			for (const job of state.jobs) {
				const previous = statuses.get(job.id);
				statuses.set(job.id, job.status);
				if (previous !== 'rendering' || previous === job.status) continue;
				if (job.status === 'completed') announce(job);
				else if (job.status === 'failed' && !popoverOpen) unseenFailure = true;
			}
		});
	});
</script>

{#if renderProject}
	{#key renderProject.id}
		<RenderQueueController
			projectId={renderProject.id}
			onerror={(error) => showToast(toUserMessage(error, m.video_editor_export_failed()), 'error')}
		/>
	{/key}
{/if}

<div class="flex items-center gap-1.5" data-export-button>
	{#if rendering || waiting > 0 || unseenFailure}
		<button
			type="button"
			class={[
				'flex h-7 items-center gap-1.5 rounded-full border px-2 text-xs tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-focus)] sm:px-2.5',
				unseenFailure && !rendering
					? 'border-destructive/40 text-destructive'
					: 'border-[var(--video-editor-border)] text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control-hover)]'
			]}
			data-export-pill
			aria-label={m.video_editor_exports_title()}
			onclick={() => (popoverOpen = true)}
		>
			{#if rendering}
				<span
					class="relative h-1.5 w-6 overflow-hidden rounded-full bg-[var(--video-editor-border)] sm:w-10"
					aria-hidden="true"
				>
					<span
						class="absolute inset-y-0 start-0 rounded-full bg-[var(--video-editor-accent)] transition-[width] duration-200 motion-reduce:transition-none"
						style:width={`${Math.round(rendering.progress * 100)}%`}
					></span>
				</span>
				<span class="hidden sm:inline"
					>{m.video_editor_export_pill_progress({
						percent: Math.round(rendering.progress * 100)
					})}</span
				>
			{:else if waiting > 0}
				<ProtectedIcon icon="pending" class="size-3.5" />
				<span class="hidden sm:inline">{m.video_editor_export_pill_queued({ count: waiting })}</span
				>
			{:else}
				<ProtectedIcon icon="error" class="size-3.5" />
				<span class="hidden sm:inline">{m.video_editor_export_pill_failed()}</span>
			{/if}
		</button>
	{/if}
	<div class="flex">
		<Button
			size="sm"
			variant="default"
			class="rounded-e-none px-2.5 [@media(pointer:coarse)]:h-9"
			disabled={!project}
			aria-label={m.common_export()}
			onpointerenter={() => exportDialogPart.prefetch()}
			onfocus={() => exportDialogPart.prefetch()}
			onclick={() => shell.run('project.export')}
		>
			<ThemeIcon role="download" />
			<span class="hidden sm:inline">{m.common_export()}</span>
		</Button>
		<Popover.Root bind:open={popoverOpen}>
			<Tip label={m.video_editor_exports_title()} side="bottom">
				{#snippet trigger(tipProps)}
					<Popover.Trigger {...tipProps}>
						{#snippet child({ props })}
							<Button
								{...props}
								size="sm"
								variant="default"
								class="rounded-s-none border-s border-s-[color-mix(in_oklab,currentColor_25%,transparent)] px-1.5 [@media(pointer:coarse)]:h-9"
								disabled={!project}
								aria-label={m.video_editor_exports_title()}
							>
								<ThemeIcon role="chevron-down" />
							</Button>
						{/snippet}
					</Popover.Trigger>
				{/snippet}
			</Tip>
			<Popover.Content
				align="end"
				class="video-editor-theme flex max-h-[min(36rem,calc(100dvh-5rem))] w-[min(26rem,calc(100vw-2rem))] flex-col gap-0 overflow-hidden border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0 text-[var(--video-editor-text)]"
				data-density="editor"
			>
				<div class="flex items-center gap-2 border-b border-[var(--video-editor-border)] px-3 py-2">
					<h2 class="flex-1 text-sm font-semibold">{m.video_editor_exports_title()}</h2>
					{#if rendering || waiting > 0}
						<Button
							size="sm"
							variant="ghost"
							class="h-7 px-2 text-xs"
							onclick={() => renderQueueStore.setPaused(!$renderQueueStore.isPaused)}
						>
							<ProtectedIcon
								icon={$renderQueueStore.isPaused ? 'play' : 'pause'}
								class="size-3.5"
							/>
							{$renderQueueStore.isPaused
								? m.video_editor_queue_resume()
								: m.video_editor_queue_pause()}
						</Button>
					{/if}
					{#if finished}
						<Button
							size="sm"
							variant="ghost"
							class="h-7 px-2 text-xs"
							onclick={() => renderQueueStore.clearFinished()}
						>
							{m.common_clear_finished()}
						</Button>
					{/if}
				</div>
				<div class="min-h-0 flex-1 overflow-y-auto">
					{#if popoverOpen && project}
						<CheckVideoSection />
					{/if}
					{#if queueRows.length > 0}
						<ul
							class="divide-y divide-[var(--video-editor-border)] border-b border-[var(--video-editor-border)]"
						>
							{#each queueRows as job (job.id)}
								<li class="px-3 py-2" data-render-queue-job={job.id}>
									<div class="flex items-start gap-2">
										<div class="min-w-0 flex-1">
											<TruncatedText text={job.name} as="p" class="text-sm font-medium" />
											<p class="text-xs text-[var(--video-editor-muted)] tabular-nums">
												{job.status === 'rendering'
													? jobSettingsText(job)
													: `${jobSettingsText(job)} · ${jobStatusText(job)}`}
											</p>
										</div>
										<div class="flex shrink-0 gap-0.5">
											{#if job.status === 'failed' || job.status === 'cancelled'}
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label={m.video_editor_queue_retry()}
													onclick={() => renderQueueStore.retry(job.id)}
												>
													<ThemeIcon role="refresh" />
												</Button>
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label={m.video_editor_queue_remove()}
													onclick={() => renderQueueStore.remove(job.id)}
												>
													<ThemeIcon role="close" />
												</Button>
											{:else}
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label={m.video_editor_queue_cancel()}
													onclick={() => renderQueueRunner.cancel(job.id)}
												>
													<ThemeIcon role="close" />
												</Button>
											{/if}
										</div>
									</div>
									{#if job.status === 'rendering'}
										<RenderProgress
											class="mt-2"
											startedAt={job.startedAt}
											progress={{
												phase: job.phase ?? 'preparing',
												progress: job.progress,
												framesDone: job.framesDone ?? 0,
												totalFrames:
													job.totalFrames ??
													Math.max(0, job.settings.range.endFrame - job.settings.range.startFrame)
											}}
										/>
									{/if}
									{#if job.error}
										<p class="mt-1 text-xs text-destructive">{job.error}</p>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
					{#if popoverOpen && project}
						<div class="px-3 py-2">
							<h3 class="mb-2 text-xs font-medium text-[var(--video-editor-muted)]">
								{m.video_editor_exports_previous()}
							</h3>
							<SavedExportsPanel
								projectId={project.id}
								refreshKey={jobs
									.filter((job) => job.status === 'completed')
									.map((job) => job.id)
									.join(',')}
								{postingPath}
								onopen={(path) => guarded(() => openSavedExport(path))()}
								onpost={workspaceId ? (path, name) => void useInPost(path, name) : undefined}
							/>
						</div>
					{/if}
				</div>
			</Popover.Content>
		</Popover.Root>
	</div>
</div>

{#if exportDialogPart.component}
	<exportDialogPart.component bind:this={exportDialog} {project} />
{:else if exportDialogPart.fallbackOpen}
	<LazyDialogFallback
		open={exportDialogPart.fallbackOpen}
		loading={exportDialogPart.loading}
		error={exportDialogPart.error}
		onretry={() => exportDialogPart.retry()}
		ondismiss={() => exportDialogPart.dismiss()}
	/>
{/if}
