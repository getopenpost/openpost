<!--
	Repeat the selected clips: 1-100 copies with a gap and an optional end
	boundary. The preview lists every copy before the one undoable edit.
-->
<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { formatTimelinePreviewTimecode } from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { planRepeat } from '#lib/video-editor/timeline/actions/repeat.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let { open = $bindable(false), itemIds }: { open?: boolean; itemIds: string[] } = $props();

	let copies = $state(2);
	let gapSeconds = $state(0);
	/** Empty means no end boundary; number inputs bind null while cleared. */
	let endSeconds = $state<number | null>(null);
	const validCopies = $derived(Number.isInteger(copies) && copies >= 1 && copies <= 100);
	const end = $derived(endSeconds !== null && Number.isFinite(endSeconds) ? endSeconds : undefined);
	const plan = $derived(
		validCopies && gapSeconds >= 0
			? planRepeat({ itemIds, copies, gapSeconds, endSeconds: end })
			: null
	);

	function repeat(): void {
		if (!plan) return;
		void editorCommands.invoke('clip.repeat', { itemIds, copies, gapSeconds, endSeconds: end });
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme w-[calc(100%_-_1rem)] max-w-[440px] border-border bg-popover text-popover-foreground sm:max-w-[440px]"
	>
		<Dialog.Header>
			<Dialog.Title class="text-base">{m.video_editor_repeat()}</Dialog.Title>
		</Dialog.Header>
		<form
			class="mt-3 grid gap-3"
			onsubmit={(event) => {
				event.preventDefault();
				repeat();
			}}
		>
			<div class="grid grid-cols-2 gap-3">
				<label class="grid gap-1.5 text-xs font-medium">
					{m.video_editor_repeat_copies()}
					<Input type="number" min={1} max={100} step={1} bind:value={copies} />
				</label>
				<label class="grid gap-1.5 text-xs font-medium">
					{m.video_editor_repeat_gap()}
					<Input type="number" min={0} max={3600} step={0.1} bind:value={gapSeconds} />
				</label>
			</div>
			<label class="grid gap-1.5 text-xs font-medium">
				{m.video_editor_repeat_end()}
				<Input type="number" min={0} step={0.1} bind:value={endSeconds} />
			</label>
			<div class="rounded-md border border-border bg-muted px-3 py-2.5 text-xs">
				<p class="font-medium" aria-live="polite" data-repeat-preview>
					{plan
						? m.video_editor_repeat_preview({
								count: String(plan.items.length),
								end: (plan.endFrame / timelineStore.fps).toFixed(1)
							})
						: m.video_editor_repeat_blocked()}
				</p>
				{#if plan}
					<ol class="mt-2 max-h-32 overflow-y-auto text-[11px]">
						{#each plan.items as item (item.id)}
							<li class="flex items-center justify-between gap-2 py-0.5">
								<span class="truncate" dir="auto">{item.label}</span>
								<span class="shrink-0 font-mono text-[var(--video-editor-muted)]">
									{formatTimelinePreviewTimecode(item.from, timelineStore.fps)}
								</span>
							</li>
						{/each}
					</ol>
				{/if}
			</div>
			<Dialog.Footer class="mt-2">
				<Button type="button" variant="ghost" class="h-8 min-h-8" onclick={() => (open = false)}>
					{m.common_cancel()}
				</Button>
				<Button type="submit" class="h-8 min-h-8" disabled={!plan}>
					{m.video_editor_repeat()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
