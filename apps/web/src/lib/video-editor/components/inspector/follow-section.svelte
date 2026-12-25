<!-- Follow: draw a box on a clip, track the object, and apply position keyframes to targets or zoom. -->
<script lang="ts">
	import { NumberControl, Section, SwitchRow } from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { targetsLocked } from '../../inspector/inspector-gestures.ts';
	import { motionSession } from '../../motion/motion-session.svelte.ts';
	import type { TimelineItem } from '../../project/types.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { sourceFrameToTimelineOffset } from '../../timeline/source-time-map.ts';

	let {
		item,
		defaultOpen,
		onedit
	}: { item: TimelineItem; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked([item]));
	const busy = $derived(motionSession.busyItemId === item.id);
	const drawing = $derived(
		motionSession.boxMode?.kind === 'follow' && motionSession.boxMode.itemId === item.id
	);
	const drawn = $derived(
		motionSession.drawnFollowBox?.itemId === item.id ? motionSession.drawnFollowBox : null
	);
	const lastFollow = $derived(
		motionSession.lastFollow?.sourceItemId === item.id ? motionSession.lastFollow : null
	);

	// Candidate targets that overlap this video clip (titles, stickers, images, shapes, lotties).
	const targetCandidates = $derived.by(() => {
		const clipEnd = item.from + item.durationInFrames;
		return timelineStore.items.filter(
			(candidate) =>
				candidate.id !== item.id &&
				candidate.type !== 'audio' &&
				candidate.type !== 'adjustment' &&
				candidate.from < clipEnd &&
				candidate.from + candidate.durationInFrames > item.from
		);
	});

	let selectedTargetIds = $state<string[]>([]);
	let createZoom = $state(false);
	let zoomLevel = $state(1.8);
	let feedback = $state('');

	function toggleTarget(id: string, checked: boolean): void {
		if (checked) {
			if (!selectedTargetIds.includes(id)) selectedTargetIds = [...selectedTargetIds, id];
		} else {
			selectedTargetIds = selectedTargetIds.filter((entry) => entry !== id);
		}
	}

	function startDraw(resumeFromFrame?: number): void {
		feedback = '';
		if (resumeFromFrame !== undefined) {
			setCurrentFrame(resumeFromFrame);
		} else if (
			timelineStore.currentFrame < item.from ||
			timelineStore.currentFrame >= item.from + item.durationInFrames
		) {
			setCurrentFrame(item.from);
		}
		motionSession.boxMode = { kind: 'follow', itemId: item.id, resumeFromFrame };
	}

	function timelineFrameForSourceTime(seconds: number): number {
		const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : timelineStore.fps;
		const offset = sourceFrameToTimelineOffset(item, seconds * sourceFps, timelineStore.fps);
		return Math.max(
			item.from,
			Math.min(item.from + item.durationInFrames - 1, Math.round(item.from + offset))
		);
	}

	async function runFollow(): Promise<void> {
		if (!drawn) return;
		if (!createZoom && selectedTargetIds.length === 0) {
			feedback = m.motion_follow_pick_target();
			return;
		}
		feedback = '';
		const activeTargets = selectedTargetIds.filter((id) =>
			targetCandidates.some((candidate) => candidate.id === id)
		);
		const result = await editorCommands.invoke('motion.follow', {
			sourceItemId: item.id,
			box: drawn.box,
			anchorFrame: drawn.anchorFrame,
			startFrame:
				motionSession.boxMode?.kind === 'follow' &&
				motionSession.boxMode.resumeFromFrame !== undefined
					? motionSession.boxMode.resumeFromFrame
					: undefined,
			targetItemIds: activeTargets,
			createZoom,
			zoom: zoomLevel,
			preserveOffset: true
		});
		if (!result.ok) {
			if (!result.silent) feedback = result.message;
			return;
		}
		onedit();
	}
</script>

<Section id="inspector.follow" label={m.motion_follow_action()} {defaultOpen}>
	<div class="flex flex-col gap-1.5 px-2.5 pb-2" data-testid="clip-follow-section">
		<div class="flex flex-wrap gap-1">
			<Button
				size="sm"
				variant={drawing ? 'secondary' : 'outline'}
				disabled={locked || busy}
				onclick={() => startDraw()}
			>
				{m.motion_follow_draw_box()}
			</Button>
			{#if drawn}
				<Button
					size="sm"
					disabled={locked || busy || (!createZoom && selectedTargetIds.length === 0)}
					onclick={() => void runFollow()}
				>
					{m.grow_follow()}
				</Button>
			{/if}
		</div>

		{#if drawing}
			<p class="text-xs text-[var(--video-editor-muted)]">{m.motion_follow_draw_hint()}</p>
		{/if}

		{#if targetCandidates.length > 0}
			<div class="flex flex-col gap-1 pt-0.5">
				<span class="text-xs text-[var(--video-editor-muted)]">{m.motion_follow_targets()}</span>
				{#each targetCandidates as candidate (candidate.id)}
					<label class="flex min-h-7 items-center gap-2 text-xs [@media(pointer:coarse)]:min-h-11">
						<Checkbox
							checked={selectedTargetIds.includes(candidate.id)}
							onCheckedChange={(checked) => toggleTarget(candidate.id, checked === true)}
						/>
						<span class="truncate">{candidate.label}</span>
					</label>
				{/each}
			</div>
		{/if}

		<SwitchRow
			label={m.motion_follow_zoom()}
			checked={createZoom}
			disabled={locked || busy}
			onchange={(next) => {
				createZoom = next;
			}}
		/>
		{#if createZoom}
			<NumberControl
				label={m.common_zoom()}
				value={zoomLevel}
				defaultValue={1.8}
				min={1.1}
				max={4}
				step={0.1}
				unit="×"
				disabled={locked || busy}
				oncommit={(next) => {
					zoomLevel = next;
				}}
			/>
		{/if}

		{#if lastFollow && lastFollow.lostRanges.length > 0}
			<div class="flex flex-col gap-1 border-t border-[var(--video-editor-border)] pt-1.5">
				{#each lastFollow.lostRanges as range, idx (range.start + '-' + idx)}
					<div class="flex items-center justify-between gap-2 text-xs">
						<span class="text-warning tabular-nums">
							{m.motion_follow_lost_at({ time: range.start.toFixed(1) })}
						</span>
						<Button
							size="sm"
							variant="ghost"
							disabled={locked || busy}
							onclick={() => startDraw(timelineFrameForSourceTime(range.start))}
						>
							{m.motion_follow_fix_from_here()}
						</Button>
					</div>
				{/each}
			</div>
		{/if}

		{#if feedback}
			<p class="text-xs text-destructive" role="alert">{feedback}</p>
		{/if}
	</div>
</Section>
