<!--
	The header's one status chip: save state, background tasks and an attached
	agent, in that priority. A quiet glyph while all is well; words only for a
	failure or running work. Clicking it lists every task with its progress,
	Cancel and recent failures. Background work is reported only here.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import ProgressMeter from '#lib/components/progress-meter.svelte';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { mediaTasks } from '#lib/video-editor/media/media-tasks.svelte.ts';
	import { mediaTaskMeta, mediaTaskStageLabel } from '#lib/video-editor/media/media-task-labels.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';

	const shell = getEditorShell();
	const { dialogs } = shell;

	const tasks = $derived(mediaTasks.list);
	const failures = $derived(shell.taskFailures);
	const agent = $derived(shell.agent.state);
	const dirty = $derived(timelineStore.isDirty || editorSession.projectDirty);
	const savedLabel = $derived(
		shell.env.cloudStorage ? m.video_editor_saved_cloud() : m.image_editor_public_saved_device()
	);
	const saveLabel = $derived(
		editorSession.saveError
			? editorSession.saveConflict
				? m.video_editor_conflict_title()
				: m.video_editor_save_failed()
			: editorSession.saving
				? m.video_editor_saving()
				: dirty
					? m.video_editor_status_unsaved()
					: savedLabel
	);
	const agentLabel = $derived(
		agent === 'working' ? m.editor_agent_status_working() : m.editor_agent_status_connected()
	);
	// Percentages appear only once tasks report progress; until then the
	// spinner says the work is running.
	const averageProgress = $derived.by(() => {
		if (tasks.length === 0 || tasks.some((task) => task.progress === null)) return null;
		const average = tasks.reduce((sum, task) => sum + (task.progress ?? 0), 0) / tasks.length;
		return average > 0 ? average : null;
	});
	const tasksLabel = $derived(
		tasks.length === 0
			? ''
			: tasks.length === 1
				? mediaTaskStageLabel(tasks[0]!)
				: m.video_editor_background_task_more({
						task: mediaTaskStageLabel(tasks[0]!),
						count: tasks.length - 1
					})
	);
	const tasksMeta = $derived(
		averageProgress === null ? tasksLabel : `${tasksLabel} ${Math.round(averageProgress * 100)}%`
	);
	// Save state always leads. Background work and an attached agent show only
	// once everything is stored; while saving or unsaved, tasks sit beside it.
	const tone = $derived(
		editorSession.saveError
			? 'error'
			: editorSession.saving
				? 'saving'
				: dirty
					? 'dirty'
					: failures.length > 0
						? 'error'
						: tasks.length > 0
							? 'busy'
							: agent !== 'none'
								? 'agent'
								: 'saved'
	);
	const chipLabel = $derived(
		tone === 'error'
			? editorSession.saveError
				? saveLabel
				: (failures.at(-1)?.label ?? saveLabel)
			: tone === 'busy'
				? tasksLabel
				: tone === 'agent'
					? agentLabel
					: saveLabel
	);
	const chipMeta = $derived(
		tone === 'busy'
			? averageProgress === null
				? ''
				: `${Math.round(averageProgress * 100)}%`
			: (tone === 'saving' || tone === 'dirty') && tasks.length > 0
				? tasksMeta
				: ''
	);

	// Saved, saving, unsaved and an attached agent read from the glyph alone.
	const showText = $derived(tone === 'error' || tone === 'busy');

	const lastSavedLabel = $derived(
		editorSession.lastSavedAt === null
			? ''
			: m.video_editor_status_last_saved({
					time: new Intl.DateTimeFormat(getLocale(), { timeStyle: 'short' }).format(
						editorSession.lastSavedAt
					)
				})
	);

	function saveAction(): void {
		if (editorSession.saveConflict) dialogs.openHistory();
		else if (editorSession.saveError) void shell.retrySave();
		else shell.save();
	}
</script>

<Popover.Root>
	<!-- The glyph alone carries the state, so its words live in the tooltip. -->
	<Tip label={chipLabel} disabled={showText}>
		{#snippet trigger(tipProps)}
			<Popover.Trigger {...tipProps}>
				{#snippet child({ props })}
					<Button
						{...props}
						type="button"
						variant="ghost"
						size="sm"
						class="h-8 max-w-64 min-w-8 gap-1.5 rounded-full text-xs font-normal {showText
							? 'px-2'
							: 'px-0'} {tone === 'error'
							? 'text-destructive hover:text-destructive'
							: 'text-[var(--video-editor-muted)]'}"
						aria-label={`${m.video_editor_status_details()}: ${chipLabel}${chipMeta ? ` ${chipMeta}` : ''}`}
						data-editor-status={tone}
					>
						{#if tone === 'error'}
							<ProtectedIcon icon="error" class="size-3.5 shrink-0" />
						{:else if tone === 'busy' || tone === 'saving'}
							<ProtectedIcon
								icon="loading"
								class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
							/>
						{:else if tone === 'agent'}
							<span
								class="size-2 shrink-0 rounded-full bg-[var(--video-editor-focus)] {agent ===
								'working'
									? 'motion-safe:animate-pulse'
									: ''}"
								aria-hidden="true"
							></span>
						{:else if tone === 'dirty'}
							<span
								class="size-1.5 shrink-0 rounded-full bg-[var(--video-editor-muted)]"
								aria-hidden="true"
							></span>
						{:else}
							<ProtectedIcon icon="success" class="size-3.5 shrink-0" />
						{/if}
						{#if showText}
							<span class={chipMeta ? 'shrink-0' : 'truncate'}>{chipLabel}</span>
						{/if}
						{#if showText && chipMeta}
							<span class="min-w-0 truncate tabular-nums"
								>{tone === 'busy' ? chipMeta : `· ${chipMeta}`}</span
							>
						{/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
		{/snippet}
	</Tip>
	<Popover.Content
		side="bottom"
		align="end"
		class="video-editor-theme w-80 space-y-3 p-3"
		data-density="editor"
	>
		<div class="flex items-center gap-2 text-xs">
			<span class="min-w-0 flex-1 truncate text-[var(--video-editor-text)]">{saveLabel}</span>
			{#if editorSession.saveError || dirty}
				<Button size="xs" variant="outline" onclick={saveAction}>
					{editorSession.saveConflict
						? m.video_editor_history()
						: editorSession.saveError
							? m.common_retry()
							: m.video_editor_status_save_now()}
				</Button>
			{/if}
		</div>
		{#if editorSession.saveError && !editorSession.saveConflict}
			<p class="text-xs text-[var(--video-editor-muted)]">{editorSession.saveError}</p>
		{:else if lastSavedLabel}
			<p class="flex items-center gap-2 text-xs text-[var(--video-editor-muted)]">
				<span class="min-w-0 flex-1 truncate">{lastSavedLabel}</span>
				{#if shell.env.cloudStorage}
					<Button size="xs" variant="ghost" onclick={() => dialogs.openHistory()}>
						{m.video_editor_history()}
					</Button>
				{/if}
			</p>
		{/if}

		{#if agent !== 'none'}
			<div class="border-t border-[var(--video-editor-border)] pt-3 text-xs">
				<p class="flex items-center gap-2 text-[var(--video-editor-text)]">
					<span
						class="size-2 shrink-0 rounded-full bg-[var(--video-editor-focus)]"
						aria-hidden="true"
					></span>
					{agentLabel}
				</p>
			</div>
		{/if}

		{#if tasks.length > 0}
			<ul
				class="space-y-2 border-t border-[var(--video-editor-border)] pt-3"
				aria-label={m.video_editor_background_tasks()}
			>
				{#each tasks as task (task.id)}
					<li class="text-xs">
						<div class="flex min-w-0 items-center gap-2">
							<span class="min-w-0 flex-1">
								<span class="block truncate text-[var(--video-editor-text)]" dir="auto"
									>{task.label}</span
								>
								<span class="block truncate text-[var(--video-editor-muted)]"
									>{mediaTaskStageLabel(task)}</span
								>
							</span>
							<span class="shrink-0 text-[var(--video-editor-muted)] tabular-nums"
								>{mediaTaskMeta(task)}</span
							>
							{#if task.cancellable}
								<Tip label={m.common_cancel()}>
									{#snippet trigger(props)}
										<Button
											{...props}
											variant="ghost"
											size="icon-xs"
											class="shrink-0"
											disabled={task.status === 'cancelling'}
											aria-label={`${m.common_cancel()}: ${task.label}`}
											onclick={() => mediaTasks.cancel(task.id)}
										>
											<ThemeIcon role="close" class="size-3.5" />
										</Button>
									{/snippet}
								</Tip>
							{/if}
						</div>
						<ProgressMeter
							class="mt-1.5 h-1 bg-[var(--video-editor-border)]"
							fillClass="bg-[var(--video-editor-focus)]"
							fraction={task.progress || null}
							label={m.video_editor_background_task_progress()}
							phase={`${task.id}:${task.stage}`}
						/>
					</li>
				{/each}
			</ul>
		{/if}

		{#if failures.length > 0}
			<ul class="space-y-2 border-t border-[var(--video-editor-border)] pt-3">
				{#each failures as failure (failure.id)}
					<li class="flex items-start gap-2 text-xs">
						<ProtectedIcon icon="error" class="mt-0.5 size-3.5 shrink-0 text-destructive" />
						<span class="min-w-0 flex-1">
							<span class="block text-[var(--video-editor-text)]">{failure.label}</span>
							<span class="block text-[var(--video-editor-muted)]">{failure.message}</span>
						</span>
						<Tip label={m.common_dismiss()}>
							{#snippet trigger(props)}
								<Button
									{...props}
									variant="ghost"
									size="icon-xs"
									class="shrink-0"
									aria-label={`${m.common_dismiss()}: ${failure.label}`}
									onclick={() => shell.dismissFailure(failure.id)}
								>
									<ThemeIcon role="close" class="size-3.5" />
								</Button>
							{/snippet}
						</Tip>
					</li>
				{/each}
			</ul>
		{/if}
	</Popover.Content>
</Popover.Root>
<span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
	{tone === 'busy' || tone === 'agent' || tone === 'error' ? chipLabel : ''}
</span>
