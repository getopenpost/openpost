<script lang="ts">
	import { NumberControl, Section, SelectRow } from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { demoSession } from '../../demo/session.svelte.ts';
	import { editorSelection } from '../../editor-selection.svelte.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import { focusInterval, sourceBoundary } from '../../demo/focus-timeline.ts';
	import { DEFAULT_EDGE_SNAP_RATIO } from '../../demo/auto-zoom.ts';
	import type { TimelineItem, FocusZoom } from '../../project/types.ts';
	let { item, defaultOpen }: { item: TimelineItem; defaultOpen: boolean } = $props();
	const list = $derived(item.demo?.role === 'screen' ? (item.demo.focus ?? []) : []);
	const fps = $derived(timelineStore.fps);
	const demoCursor = $derived(item.demo?.role === 'screen' ? item.demo.cursor : undefined);
	const pointerTrack = $derived(
		demoCursor?.trackId
			? timelineStore.pointerTracks.find((t) => t.id === demoCursor.trackId)
			: undefined
	);
	const hasCursor = $derived(Boolean(pointerTrack?.samples.length || demoCursor?.points?.length));
	let feedback = $state('');
	let busy = $state<'zoom' | 'trim' | null>(null);
	/** Only a chosen zoom is highlighted, because the delete keys take what is highlighted. */
	const active = $derived(
		list.find((z) => z.id === editorSelection.partId) ?? (list.length === 1 ? list[0] : undefined)
	);
	function editing(_node: HTMLElement, id: string) {
		demoSession.editing = id;
		return {
			update(next: string) {
				id = next;
				demoSession.editing = id;
			},
			destroy() {
				if (demoSession.editing === id) demoSession.editing = null;
			}
		};
	}
	function edit(z: FocusZoom, patch: Partial<FocusZoom>) {
		void editorCommands.invoke('focus.update', { itemId: item.id, focusId: z.id, ...patch });
	}
	function interval(z: FocusZoom, start: number, end: number) {
		const a = sourceBoundary(item, start * fps, fps),
			b = sourceBoundary(item, end * fps, fps);
		edit(z, { start: Math.min(a, b), end: Math.max(a, b) });
	}
	async function zoomOnClicks() {
		busy = 'zoom';
		feedback = '';
		try {
			const result = await editorCommands.invoke('focus.zoomOnClicks', { itemId: item.id });
			feedback = result.ok ? '' : result.message;
		} finally {
			busy = null;
		}
	}
	async function trimDeadTime() {
		busy = 'trim';
		feedback = '';
		try {
			const result = await editorCommands.invoke('demo.trimDeadTime', { itemId: item.id });
			feedback = result.ok ? '' : result.message;
		} finally {
			busy = null;
		}
	}
</script>

<Section
	id="inspector.focus"
	label={m.common_zoom()}
	{defaultOpen}
	summary={list.length ? String(list.length) : undefined}
>
	<div class="grid min-w-0 gap-1 px-2.5 pb-2" use:editing={item.id}>
		<div class="flex flex-wrap gap-1">
			<Button size="sm" variant="outline" disabled={busy !== null} onclick={zoomOnClicks}
				>{m.demo_zoom_on_clicks()}</Button
			>
			<Button size="sm" variant="ghost" disabled={busy !== null} onclick={trimDeadTime}
				>{m.demo_trim_dead_time()}</Button
			>
			<Button
				size="sm"
				variant="ghost"
				disabled={busy !== null}
				onclick={() => {
					editorSelection.partId = null;
					demoSession.target = { itemId: item.id, kind: 'focus' };
					if (
						timelineStore.currentFrame < item.from ||
						timelineStore.currentFrame >= item.from + item.durationInFrames
					)
						setCurrentFrame(item.from);
				}}>{m.demo_add()}</Button
			>
			<Button
				size="sm"
				variant="ghost"
				disabled={busy !== null}
				onclick={() => editorCommands.invoke('focus.analyze', { itemId: item.id })}
				>{m.demo_find()}</Button
			>
		</div>
		{#if feedback}<p class="text-xs text-muted-foreground" role="alert">{feedback}</p>{/if}
		{#if demoSession.target?.itemId === item.id}<p class="text-xs text-muted-foreground">
				{m.demo_choose()}
			</p>{/if}
		{#each list as z (z.id)}
			{@const timing = focusInterval(item, z, fps)}
			<div class="flex min-w-0 items-center gap-1">
				<Button
					size="sm"
					variant={editorSelection.partId === z.id ? 'secondary' : 'ghost'}
					aria-pressed={editorSelection.partId === z.id}
					class="min-w-0 flex-1 justify-start tabular-nums"
					onclick={() => {
						editorSelection.partId = z.id;
						setCurrentFrame(item.from + Math.round(timing.start * fps));
					}}
					>{timing.start.toFixed(2)} – {timing.end.toFixed(2)} s · {z.zoom.toFixed(1)}×{z.mode ===
					'auto'
						? ` · ${m.video_editor_quality_auto()}`
						: ''}</Button
				>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label={m.demo_remove()}
					onclick={() => editorCommands.invoke('focus.remove', { itemId: item.id, focusId: z.id })}
				>
					<ThemeIcon role="delete" />
				</Button>
			</div>
		{/each}
		{#if active}
			{@const z = active}
			{@const t = focusInterval(item, z, fps)}
			<NumberControl
				label={m.common_zoom()}
				value={z.zoom}
				min={1}
				max={4}
				step={0.05}
				unit="×"
				oncommit={(zoom) => edit(z, { zoom })}
			/>
			<SelectRow
				label={m.common_motion()}
				value={z.motion}
				options={[
					{ value: 'gentle', label: m.demo_gentle() },
					{ value: 'smooth', label: m.video_editor_mask_convert_smooth() },
					{ value: 'quick', label: m.demo_quick() },
					{ value: 'instant', label: m.video_editor_export_ran_instant() }
				]}
				onchange={(motion) => {
					if (
						motion === 'gentle' ||
						motion === 'smooth' ||
						motion === 'quick' ||
						motion === 'instant'
					)
						edit(z, { motion });
				}}
			/>
			<NumberControl
				label={m.common_start()}
				value={t.start}
				min={0}
				max={Math.max(0, t.end - 1 / fps)}
				step={0.01}
				unit="s"
				slider={false}
				oncommit={(start) => interval(z, start, t.end)}
			/>
			<NumberControl
				label={m.common_end()}
				value={t.end}
				min={t.start + 1 / fps}
				max={item.durationInFrames / fps}
				step={0.01}
				unit="s"
				slider={false}
				oncommit={(end) => interval(z, t.start, end)}
			/>
			{#if hasCursor || z.mode === 'auto'}
				<SelectRow
					label={m.video_editor_gpu_param_tracking()}
					value={z.mode === 'auto' ? 'auto' : 'manual'}
					options={[
						{ value: 'manual', label: m.demo_manual() },
						{ value: 'auto', label: m.demo_follow_cursor() }
					]}
					onchange={(mode) => {
						if (mode === 'auto' || mode === 'manual') edit(z, { mode });
					}}
				/>
			{/if}
			{#if z.mode === 'auto'}
				<NumberControl
					label={m.demo_edge_snap()}
					value={z.edgeSnapRatio ?? DEFAULT_EDGE_SNAP_RATIO}
					min={0}
					max={0.45}
					displayScale={100}
					unit="%"
					step={0.01}
					oncommit={(edgeSnapRatio) => edit(z, { edgeSnapRatio })}
				/>
			{:else}
				{#each ['x', 'y'] as axis (axis)}
					<NumberControl
						label={axis.toUpperCase()}
						value={axis === 'x' ? z.target.x : z.target.y}
						min={0}
						max={1}
						displayScale={100}
						unit="%"
						step={0.001}
						slider={false}
						oncommit={(v) => edit(z, { target: { ...z.target, [axis]: v } })}
					/>
				{/each}
				<Button
					size="sm"
					variant="outline"
					onclick={() => {
						editorSelection.partId = z.id;
						demoSession.target = { itemId: item.id, kind: 'focus', focusId: z.id };
						setCurrentFrame(item.from + Math.round(((t.start + t.end) / 2) * fps));
					}}>{m.demo_retarget()}</Button
				>
			{/if}
		{/if}
	</div>
</Section>
