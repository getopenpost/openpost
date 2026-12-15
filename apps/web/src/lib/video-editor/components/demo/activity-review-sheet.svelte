<script lang="ts">
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Button } from '@openpost/ui/components/button';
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
			class="video-editor-theme flex w-full flex-col gap-3 bg-[var(--video-editor-panel)] p-4 text-[var(--video-editor-text)] sm:max-w-sm"
			data-density="editor"
		>
			<Sheet.Header><Sheet.Title>{m.demo_review()}</Sheet.Title></Sheet.Header>
			{#if job.status === 'running'}
				<progress class="w-full" aria-label={m.demo_status()} value={job.progress} max={1}
				></progress>
				{Math.round(job.progress * 100)}%
			{:else if job.status === 'failed'}<p role="alert">{m.demo_failed()}</p>
			{:else if !job.suggestions.length}<p>{m.demo_none()}</p>
			{:else}
				<div class="min-h-0 flex-1 overflow-y-auto">
					{#each job.suggestions as s (s.id)}
						<div class="flex flex-wrap items-center gap-2 border-b py-2 text-xs">
							<label class="flex min-h-11 flex-1 items-center gap-2">
								<Checkbox
									checked={ids.includes(s.id)}
									onCheckedChange={(v) =>
										(excluded = v ? excluded.filter((id) => id !== s.id) : [...excluded, s.id])}
								/>
								<span
									>{s.start.toFixed(1)} – {s.end.toFixed(1)} s · {s.confidence === 'high'
										? m.demo_high()
										: m.demo_medium()}<br />{s.reason === 'persistent'
										? m.demo_persistent()
										: m.demo_cluster()}</span
								>
							</label>
							<Button
								size="sm"
								variant="ghost"
								onclick={() => {
									const item = timelineStore.itemById.get(job?.itemId ?? '');
									if (item) demoSession.preview = { itemId: item.id, focus: suggestedZoom(s) };
									if (item)
										setCurrentFrame(
											sourceSecondsToTimelineFrame(item, s.start + 0.4, timelineStore.fps)
										);
								}}>{m.stock_media_preview()}</Button
							>
						</div>
					{/each}
				</div>
			{/if}
			{#if error}<p role="alert">{error}</p>{/if}
			<div class="flex flex-wrap justify-end gap-2">
				<Button variant="outline" onclick={cancel}>{m.common_cancel()}</Button>
				{#if job.suggestions.length}<Button disabled={!ids.length} onclick={apply}
						>{m.demo_apply()}</Button
					>{/if}
			</div>
		</Sheet.Content>
	</Sheet.Root>
{/if}
