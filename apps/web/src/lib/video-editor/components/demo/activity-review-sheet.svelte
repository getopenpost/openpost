<script lang="ts">
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ProgressMeter from '#lib/components/progress-meter.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { demoSession, suggestedZoom } from '../../demo/session.svelte.ts';
	import { editorCommands } from '../../commands/registry.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import { sourceSecondsToTimelineFrame } from '../../timeline/utils/media-item-frames.ts';
	const job = $derived(demoSession.analysis);
	let excluded = $state<string[]>([]);
	let initializedFor = $state('');
	let error = $state('');
	$effect(() => {
		const token = job ? `${job.key}:${job.status}:${job.suggestions.length}` : '';
		if (token === initializedFor) return;
		initializedFor = token;
		error = '';
		if (!job || job.status !== 'complete') {
			excluded = [];
			return;
		}
		const hasHigh = job.suggestions.some((s) => s.confidence === 'high');
		excluded = hasHigh
			? job.suggestions.filter((s) => s.confidence !== 'high').map((s) => s.id)
			: [];
	});
	const ids = $derived(
		job?.suggestions.filter((s) => !excluded.includes(s.id)).map((s) => s.id) ?? []
	);
	const cancel = () => editorCommands.invoke('focus.cancelAnalysis');
	async function apply() {
		const result = await editorCommands.invoke('focus.applySuggestions', {
			itemId: job?.itemId,
			ids
		});
		if (result.ok) await cancel();
		else error = result.message;
	}
</script>

{#if job}
	<Sheet.Root
		open={demoSession.review}
		onOpenChange={(open) => {
			if (!open) void cancel();
		}}
	>
		<Sheet.Content
			side="right"
			class="video-editor-theme gap-0 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)] data-[side=right]:w-full data-[side=right]:sm:max-w-sm"
			data-density="editor"
		>
			<Sheet.Header class="border-b border-[var(--video-editor-border)] px-4 py-3 pe-12">
				<Sheet.Title class="text-base">{m.demo_review()}</Sheet.Title>
			</Sheet.Header>
			<div class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
				{#if job.status === 'running'}
					<div class="px-2 py-2">
						<p class="flex justify-between gap-2 text-xs" role="status">
							{m.demo_status()}
							<span class="text-[var(--video-editor-muted)] tabular-nums"
								>{Math.round(job.progress * 100)}%</span
							>
						</p>
						<ProgressMeter
							class="mt-1.5 h-1 bg-[var(--video-editor-border)]"
							fillClass="bg-[var(--video-editor-focus)]"
							fraction={job.progress || null}
							label={m.demo_status()}
							phase={job.key}
						/>
					</div>
				{:else if job.status === 'failed'}
					<InlineNotice tone="error" size="compact" message={m.demo_failed()} />
				{:else if !job.suggestions.length}
					<p class="px-2 py-2 text-xs text-[var(--video-editor-muted)]">{m.demo_none()}</p>
				{:else}
					<ul class="flex flex-col">
						{#each job.suggestions as s (s.id)}
							<li
								class="flex items-center gap-2 rounded ps-2 pe-1 hover:bg-[var(--video-editor-control-hover)]"
							>
								<label
									class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 py-1"
								>
									<Checkbox
										checked={ids.includes(s.id)}
										onCheckedChange={(v) =>
											(excluded = v ? excluded.filter((id) => id !== s.id) : [...excluded, s.id])}
									/>
									<span class="min-w-0 flex-1 text-xs">
										<span class="flex items-baseline gap-2">
											<span class="font-medium tabular-nums" dir="ltr"
												>{s.start.toFixed(1)} – {s.end.toFixed(1)} s</span
											>
											<span class="text-[var(--video-editor-muted)]"
												>{s.confidence === 'high' ? m.demo_high() : m.demo_medium()}</span
											>
										</span>
										<span class="block text-[var(--video-editor-muted)]"
											>{s.reason === 'persistent' ? m.demo_persistent() : m.demo_cluster()}</span
										>
									</span>
								</label>
								<Button
									size="xs"
									variant="ghost"
									class="shrink-0"
									onclick={() => {
										const item = timelineStore.itemById.get(job?.itemId ?? '');
										if (item) demoSession.preview = { itemId: item.id, focus: suggestedZoom(s) };
										if (item)
											setCurrentFrame(
												sourceSecondsToTimelineFrame(item, s.start + 0.4, timelineStore.fps)
											);
									}}>{m.stock_media_preview()}</Button
								>
							</li>
						{/each}
					</ul>
				{/if}
				{#if error}
					<InlineNotice tone="error" size="compact" class="mt-2" message={error} />
				{/if}
			</div>
			<div
				class="flex shrink-0 items-center gap-2 border-t border-[var(--video-editor-border)] px-4 py-3"
			>
				<span class="min-w-0 flex-1 truncate text-xs text-[var(--video-editor-muted)] tabular-nums">
					{#if job.suggestions.length}{m.common_selected({ count: ids.length })}{/if}
				</span>
				<Button size="sm" variant="ghost" onclick={cancel}>
					{job.status === 'running' || job.suggestions.length
						? m.common_cancel()
						: m.common_close()}
				</Button>
				{#if job.suggestions.length}
					<Button size="sm" disabled={!ids.length} onclick={apply}>{m.demo_apply()}</Button>
				{/if}
			</div>
		</Sheet.Content>
	</Sheet.Root>
{/if}
