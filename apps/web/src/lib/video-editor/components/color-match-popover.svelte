<script lang="ts">
	/**
	 * Match color popover on the Color page dock: pick a reference clip (whole
	 * clip or current playhead frame) and blend strength, then invoke `color.match`.
	 */
	import * as Popover from '@openpost/ui/components/popover';
	import { Slider } from '@openpost/ui/components/slider';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { formatTimelinePreviewTimecode } from '#lib/video-editor/preview/timeline-preview-scrub.ts';
	import { isColorTimelineItem } from '#lib/video-editor/timeline/color-mini-timeline.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		targetItemIds,
		onedit,
		onstatus
	}: {
		targetItemIds: readonly string[];
		onedit: () => void;
		onstatus: (message: string) => void;
	} = $props();

	let open = $state(false);
	let referenceItemId = $state('');
	let sampleScope = $state<'clip' | 'frame'>('clip');
	let strength = $state(100);
	let matching = $state(false);
	let errorMessage = $state('');

	const visualItems = $derived(
		timelineStore.items
			.filter(isColorTimelineItem)
			.toSorted((left, right) => left.from - right.from)
	);
	const targetSet = $derived(new Set(targetItemIds));
	const candidateReferences = $derived(
		visualItems.filter((item) => !(targetSet.size === 1 && targetSet.has(item.id)))
	);
	const disabledReason = $derived(
		targetItemIds.length === 0
			? m.video_editor_select_clip()
			: candidateReferences.length === 0
				? m.video_editor_color_match_need_reference()
				: ''
	);
	const canOpen = $derived(disabledReason === '');
	const selectedReference = $derived(
		candidateReferences.find((item) => item.id === referenceItemId) ?? candidateReferences[0]
	);
	const playheadOnReference = $derived(
		selectedReference !== undefined &&
			timelineStore.currentFrame >= selectedReference.from &&
			timelineStore.currentFrame < selectedReference.from + selectedReference.durationInFrames
	);
	const scopeOptions = $derived([
		{ value: 'clip' as const, label: m.video_editor_text_motion_whole_clip() },
		{ value: 'frame' as const, label: m.video_editor_color_match_current_frame() }
	]);

	$effect(() => {
		if (!open) return;
		errorMessage = '';
		if (!candidateReferences.some((item) => item.id === referenceItemId)) {
			// Default to the nearest preceding clip, or the first available other clip.
			const firstTarget = visualItems.find((item) => targetSet.has(item.id));
			const preceding = firstTarget
				? candidateReferences.findLast((item) => item.from < firstTarget.from)
				: undefined;
			referenceItemId = preceding?.id ?? candidateReferences[0]?.id ?? '';
		}
	});

	function clipOptionLabel(item: (typeof visualItems)[number], index: number): string {
		const time = formatTimelinePreviewTimecode(item.from, timelineStore.fps).slice(0, 8);
		const name = item.label?.trim() || `${m.video_editor_clip()} ${index + 1}`;
		return `${name} · ${time}`;
	}

	async function applyMatch(): Promise<void> {
		if (!selectedReference || matching || targetItemIds.length === 0) return;
		matching = true;
		errorMessage = '';
		onstatus(m.video_editor_color_match_matching());
		try {
			const referenceFrame =
				sampleScope === 'frame'
					? playheadOnReference
						? timelineStore.currentFrame
						: selectedReference.from + Math.floor(selectedReference.durationInFrames / 2)
					: undefined;
			const result = await editorCommands.invoke('color.match', {
				itemIds: [...targetItemIds],
				reference:
					referenceFrame !== undefined
						? { itemId: selectedReference.id, frame: referenceFrame }
						: selectedReference.id,
				strength: Math.round(strength) / 100
			});
			if (!result.ok) {
				errorMessage = result.message;
				onstatus('');
				return;
			}
			onstatus(m.video_editor_color_match_applied());
			onedit();
			open = false;
		} catch (error) {
			errorMessage = toUserMessage(error, m.video_editor_color_sample_unavailable());
			onstatus('');
		} finally {
			matching = false;
		}
	}
</script>

<Popover.Root bind:open>
	<Tip label={disabledReason} disabled={canOpen}>
		{#snippet trigger(tipProps)}
			<span {...tipProps} class="inline-flex">
				<Popover.Trigger>
					{#snippet child({ props })}
						<button
							{...props}
							type="button"
							class="dock-action"
							disabled={!canOpen}
							data-color-match-trigger
						>
							<ThemeIcon role="sparkles" class="size-3.5" />
							{m.video_editor_color_match()}
						</button>
					{/snippet}
				</Popover.Trigger>
			</span>
		{/snippet}
	</Tip>
	<Popover.Content
		align="end"
		side="top"
		sideOffset={6}
		class="video-editor-theme w-72 max-w-[calc(100vw-1rem)] border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-3 text-[var(--video-editor-text)]"
		data-color-match-popover
	>
		<div class="flex flex-col gap-3">
			<label class="flex flex-col gap-1 text-xs">
				<span class="text-[var(--video-editor-muted)]"
					>{m.video_editor_color_match_reference()}</span
				>
				<select
					bind:value={referenceItemId}
					class="h-8 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 text-xs text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
					data-color-match-reference
				>
					{#each candidateReferences as clip, index (clip.id)}
						<option value={clip.id}>{clipOptionLabel(clip, index)}</option>
					{/each}
				</select>
			</label>

			<div class="flex flex-col gap-1 text-xs">
				<span class="text-[var(--video-editor-muted)]">{m.image_editor_sample_from()}</span>
				<SegmentedControl
					label={m.image_editor_sample_from()}
					value={sampleScope}
					options={scopeOptions}
					onchange={(next) => (sampleScope = next)}
				/>
			</div>

			<div class="flex flex-col gap-1.5 text-xs">
				<div class="flex items-center justify-between">
					<span class="text-[var(--video-editor-muted)]">{m.common_strength()}</span>
					<span class="tabular-nums">{Math.round(strength)}%</span>
				</div>
				<Slider
					min={0}
					max={100}
					step={1}
					value={strength}
					ariaLabel={m.common_strength()}
					onValueChange={(next) => (strength = next)}
					onKeydown={(event) => event.stopPropagation()}
				/>
			</div>

			{#if errorMessage}
				<p class="text-xs text-destructive" role="alert">{errorMessage}</p>
			{/if}

			<div class="flex justify-end">
				<button
					type="button"
					class="match-apply"
					disabled={!selectedReference || matching}
					onclick={() => void applyMatch()}
					data-color-match-apply
				>
					{matching ? m.video_editor_color_match_matching() : m.media_apply()}
				</button>
			</div>
		</div>
	</Popover.Content>
</Popover.Root>

<style>
	.match-apply {
		display: inline-flex;
		height: 1.875rem;
		align-items: center;
		justify-content: center;
		border-radius: 0.25rem;
		background: var(--video-editor-selection);
		padding-inline: 0.75rem;
		font-size: 12px;
		font-weight: 500;
		color: var(--video-editor-selection-text);
	}
	.match-apply:disabled {
		opacity: 0.5;
	}
	.match-apply:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		.match-apply,
		select {
			min-height: 2.75rem;
		}
	}
</style>
