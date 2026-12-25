<!-- Hide: blur, pixelate, or cover areas on a clip, still or following, over a time range. -->
<script lang="ts">
	import {
		ColorRow,
		NumberControl,
		Section,
		SegmentedRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { editorSelection } from '../../editor-selection.svelte.ts';
	import { targetsLocked } from '../../inspector/inspector-gestures.ts';
	import { motionSession } from '../../motion/motion-session.svelte.ts';
	import { effectiveHideLostRanges } from '../../motion/hide-render.ts';
	import type { HideArea, HideAreaMode, HideAreaShape } from '../../motion/types.ts';
	import type { TimelineItem } from '../../project/types.ts';
	import { frameToSourceSeconds } from '../../media/render-plan.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { getItemSourceSpanSeconds } from '../../timeline/utils/media-item-frames.ts';
	import { sourceFrameToTimelineOffset } from '../../timeline/source-time-map.ts';

	let {
		item,
		defaultOpen,
		onedit
	}: { item: TimelineItem; defaultOpen: boolean; onedit: () => void } = $props();

	const locked = $derived(targetsLocked([item]));
	const busy = $derived(motionSession.busyItemId === item.id);
	const areas = $derived(item.hideAreas ?? []);
	const span = $derived(
		getItemSourceSpanSeconds(item, timelineStore.fps) ?? {
			start: 0,
			end: item.durationInFrames / timelineStore.fps
		}
	);
	const drawing = $derived(
		motionSession.boxMode?.kind === 'hide' && motionSession.boxMode.itemId === item.id
	);
	/** Only a chosen area is highlighted, because the delete keys take what is highlighted. */
	const activeArea = $derived(
		areas.find((a) => a.id === editorSelection.partId) ??
			(areas.length === 1 ? areas[0] : undefined)
	);
	let feedback = $state('');

	const summary = $derived(
		areas.length > 0 ? m.motion_hide_summary({ count: areas.length }) : undefined
	);

	function startDraw(existing?: HideArea, resumeFromTime?: number): void {
		feedback = '';
		if (resumeFromTime !== undefined) {
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : timelineStore.fps;
			const offset = sourceFrameToTimelineOffset(
				item,
				resumeFromTime * sourceFps,
				timelineStore.fps
			);
			setCurrentFrame(
				Math.max(
					item.from,
					Math.min(item.from + item.durationInFrames - 1, Math.round(item.from + offset))
				)
			);
		} else if (
			timelineStore.currentFrame < item.from ||
			timelineStore.currentFrame >= item.from + item.durationInFrames
		) {
			setCurrentFrame(item.from);
		}
		motionSession.boxMode = {
			kind: 'hide',
			itemId: item.id,
			hideAreaId: existing?.id,
			mode: existing?.mode ?? 'blur',
			shape: existing?.shape ?? 'rectangle',
			follow: existing?.follow ?? false,
			resumeFromTime
		};
	}

	async function updateArea(area: HideArea, patch: Partial<HideArea>): Promise<void> {
		feedback = '';
		const merged: HideArea = { ...area, ...patch };
		const result = await editorCommands.invoke('clip.hide', {
			itemId: item.id,
			areas: [
				{
					id: merged.id,
					label: merged.label,
					mode: merged.mode,
					shape: merged.shape ?? 'rectangle',
					strength: merged.strength ?? 0.65,
					color: merged.color ?? '#000000',
					box: merged.box,
					start: merged.start,
					end: merged.end,
					follow: Boolean(merged.follow),
					anchorTime:
						patch.follow && !area.follow
							? frameToSourceSeconds(item, timelineStore.currentFrame, timelineStore.fps)
							: merged.anchorTime,
					enabled: merged.enabled !== false
				}
			]
		});
		if (!result.ok && !result.silent) feedback = result.message;
		else if (result.ok) {
			if (result.notice) feedback = result.notice;
			onedit();
		}
	}

	async function removeArea(areaId: string): Promise<void> {
		feedback = '';
		const result = await editorCommands.invoke('clip.hide', {
			itemId: item.id,
			removeIds: [areaId]
		});
		if (!result.ok && !result.silent) feedback = result.message;
		else if (result.ok) {
			if (result.notice) feedback = result.notice;
			onedit();
		}
	}

	function displayStart(area: HideArea): number {
		return area.start ?? span.start;
	}

	function displayEnd(area: HideArea): number {
		return area.end ?? span.end;
	}

	function formatRange(area: HideArea): string {
		if (area.start === undefined && area.end === undefined)
			return m.video_editor_text_motion_whole_clip();
		return `${displayStart(area).toFixed(1)}-${displayEnd(area).toFixed(1)}s`;
	}

	const activeLostRanges = $derived(
		activeArea ? effectiveHideLostRanges(activeArea, span.start, span.end) : []
	);
	const currentSourceSeconds = $derived(
		Math.max(
			span.start,
			Math.min(span.end, frameToSourceSeconds(item, timelineStore.currentFrame, timelineStore.fps))
		)
	);
</script>

<Section id="inspector.hide" label={m.motion_hide_area()} {summary} {defaultOpen}>
	<div class="flex flex-col gap-1.5 px-2.5 pb-2" data-testid="clip-hide-section">
		<div class="flex flex-wrap gap-1">
			<Button
				size="sm"
				variant={drawing ? 'secondary' : 'outline'}
				disabled={locked || busy}
				onclick={() => startDraw()}
			>
				{m.motion_hide_area()}
			</Button>
		</div>

		{#if drawing}
			<p class="text-xs text-[var(--video-editor-muted)]">{m.motion_hide_draw_hint()}</p>
		{/if}

		{#if areas.length > 0}
			<div class="flex flex-col gap-0.5">
				{#each areas as area, index (area.id)}
					<Button
						size="sm"
						variant={editorSelection.partId === area.id ? 'secondary' : 'ghost'}
						aria-pressed={editorSelection.partId === area.id}
						class="justify-between tabular-nums"
						onclick={() => {
							editorSelection.partId = area.id;
						}}
					>
						<span class="truncate"
							>{area.label || m.motion_hide_area_label({ number: index + 1 })}</span
						>
						<span class="text-[var(--video-editor-muted)]">
							{formatRange(area)}
						</span>
					</Button>
				{/each}
			</div>
		{/if}

		{#if activeArea}
			{@const area = activeArea}
			<SegmentedRow
				label={m.video_editor_gpu_param_mode()}
				value={area.mode}
				defaultValue="blur"
				disabled={locked || busy}
				options={[
					{ value: 'blur' as HideAreaMode, label: m.common_blur() },
					{ value: 'pixelate' as HideAreaMode, label: m.video_editor_transition_preset_pixelate() },
					{ value: 'cover' as HideAreaMode, label: m.image_editor_cover() }
				]}
				onchange={(mode) => void updateArea(area, { mode })}
			/>
			<SegmentedRow
				label={m.image_editor_shape_kind()}
				value={area.shape ?? 'rectangle'}
				defaultValue="rectangle"
				disabled={locked || busy}
				options={[
					{ value: 'rectangle' as HideAreaShape, label: m.common_rectangle() },
					{ value: 'ellipse' as HideAreaShape, label: m.common_ellipse() }
				]}
				onchange={(shape) => void updateArea(area, { shape })}
			/>
			{#if area.mode === 'cover'}
				<ColorRow
					label={m.image_editor_color()}
					value={area.color ?? '#000000'}
					defaultValue="#000000"
					disabled={locked || busy}
					oncommit={(color) => void updateArea(area, { color })}
				/>
			{:else}
				<NumberControl
					label={m.common_strength()}
					value={area.strength ?? 0.65}
					defaultValue={0.65}
					min={0.2}
					max={1}
					step={0.05}
					displayScale={100}
					precision={0}
					unit="%"
					disabled={locked || busy}
					oncommit={(strength) => void updateArea(area, { strength })}
				/>
			{/if}
			<SwitchRow
				label={m.motion_hide_follow_subject()}
				checked={Boolean(area.follow)}
				disabled={locked || busy}
				onchange={(follow) => void updateArea(area, { follow })}
			/>
			<NumberControl
				label={m.common_start()}
				value={displayStart(area)}
				min={span.start}
				max={Math.max(span.start, displayEnd(area) - 0.05)}
				step={0.1}
				unit="s"
				slider={false}
				disabled={locked || busy}
				oncommit={(start) => void updateArea(area, { start })}
			/>
			<NumberControl
				label={m.common_end()}
				value={displayEnd(area)}
				min={Math.min(span.end, displayStart(area) + 0.05)}
				max={span.end}
				step={0.1}
				unit="s"
				slider={false}
				disabled={locked || busy}
				oncommit={(end) => void updateArea(area, { end })}
			/>
			<div class="flex flex-wrap gap-1 pt-0.5">
				<Button
					size="sm"
					variant="outline"
					disabled={locked || busy}
					onclick={() => startDraw(area)}
				>
					{m.motion_follow_draw_box()}
				</Button>
				<Button
					size="sm"
					variant="ghost"
					disabled={locked || busy}
					onclick={() =>
						void updateArea(area, {
							start: Math.min(currentSourceSeconds, displayEnd(area) - 0.05)
						})}
				>
					{m.common_start()} = {currentSourceSeconds.toFixed(1)}s
				</Button>
				<Button
					size="sm"
					variant="ghost"
					disabled={locked || busy}
					onclick={() =>
						void updateArea(area, {
							end: Math.max(currentSourceSeconds, displayStart(area) + 0.05)
						})}
				>
					{m.common_end()} = {currentSourceSeconds.toFixed(1)}s
				</Button>
				{#if area.start !== undefined || area.end !== undefined}
					<Button
						size="sm"
						variant="ghost"
						disabled={locked || busy}
						onclick={() => void updateArea(area, { start: undefined, end: undefined })}
					>
						{m.video_editor_text_motion_whole_clip()}
					</Button>
				{/if}
				<Button
					size="sm"
					variant="ghost"
					disabled={locked || busy}
					onclick={() => void removeArea(area.id)}
				>
					{m.common_remove()}
				</Button>
			</div>
			{#if activeLostRanges.length > 0}
				<div class="flex flex-col gap-1 border-t border-[var(--video-editor-border)] pt-1.5">
					{#each activeLostRanges as range, idx (range.start + '-' + idx)}
						<div class="flex flex-col gap-1 text-xs">
							<p class="text-warning" role="alert">
								{m.motion_hide_lost_warning({ time: range.start.toFixed(1) })}
							</p>
							<Button
								size="sm"
								variant="ghost"
								class="self-start"
								disabled={locked || busy}
								onclick={() => startDraw(area, range.start)}
							>
								{m.motion_follow_fix_from_here()}
							</Button>
						</div>
					{/each}
				</div>
			{/if}
		{/if}

		{#if feedback}
			<p class="text-xs text-destructive" role="alert">{feedback}</p>
		{/if}
	</div>
</Section>
