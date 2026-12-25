<script lang="ts">
	import { NumberControl, Section, SelectRow } from '#lib/components/editor-density/index.ts';
	import { Input } from '@openpost/ui/components/input';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../../commands/registry.ts';
	import { demoSession } from '../../demo/session.svelte.ts';
	import { cursorDefaults } from '../../demo/cursor-timeline.ts';
	import { mediaPool } from '../../media/pool.svelte.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
	import { getItemSourceSpanSeconds } from '../../timeline/utils/media-item-frames.ts';
	import { setCurrentFrame } from '../../timeline/actions/items.ts';
	import type { TimelineItem } from '../../project/types.ts';
	let { item, defaultOpen }: { item: TimelineItem; defaultOpen: boolean } = $props();
	const actual = $derived(
		item.mediaId ? mediaPool.get(item.mediaId)?.capture?.cursor?.actual : undefined
	);
	const cursor = $derived(item.demo?.role === 'screen' ? item.demo.cursor : undefined);
	const c = $derived(cursor ?? cursorDefaults);
	const span = $derived(getItemSourceSpanSeconds(item, timelineStore.fps));
	const visiblePoints = $derived(
		c.points?.filter((p) => !span || (p.time >= span.start && p.time < span.end)) ?? []
	);
	const pointerTrack = $derived(
		cursor?.trackId ? timelineStore.pointerTracks.find((t) => t.id === cursor.trackId) : undefined
	);
	const hasClicks = $derived(
		Boolean(
			span &&
			(pointerTrack?.buttons.some(
				(b) => b.down && b.button === 0 && b.time >= span.start && b.time <= span.end
			) ||
				visiblePoints.some((p) => p.click))
		)
	);
	let input = $state<HTMLInputElement | null>(null);
	let error = $state('');
	function update(patch: Record<string, string | number | boolean>) {
		void editorCommands.invoke('cursor.set', { itemId: item.id, ...patch });
	}
	async function load() {
		if (!input) return;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		const itemId = item.id;
		try {
			if (file.size > 32 * 1024 * 1024) {
				error = m.demo_budget();
				return;
			}
			const result = await editorCommands.invoke('cursor.import', {
				itemId,
				json: await file.text()
			});
			error = result.ok ? '' : result.message;
		} catch {
			error = m.demo_json();
		}
	}
</script>

<Section id="inspector.cursor" label={m.video_editor_record_cursor_mode()} {defaultOpen}>
	<div class="grid min-w-0 gap-2 px-2.5 pb-2 text-xs">
		{#if actual !== 'never'}<p class="text-muted-foreground">
				{actual === 'always' || actual === 'motion' ? m.demo_embedded() : m.demo_unknown()}
			</p>{/if}
		<Input
			class="hidden"
			type="file"
			accept=".json,application/json"
			bind:ref={input}
			onchange={load}
		/>
		<div class="flex flex-wrap gap-1">
			<Button size="sm" variant="outline" onclick={() => input?.click()}>{m.demo_import()}</Button>
			<Button
				size="sm"
				variant="ghost"
				onclick={() => {
					if (
						timelineStore.currentFrame < item.from ||
						timelineStore.currentFrame >= item.from + item.durationInFrames
					)
						setCurrentFrame(item.from);
					demoSession.target = { itemId: item.id, kind: 'pointer' };
				}}>{m.demo_point()}</Button
			>
			{#if hasClicks}
				<Button
					size="sm"
					variant="ghost"
					onclick={async () => {
						const result = await editorCommands.invoke('focus.zoomOnClicks', { itemId: item.id });
						error = result.ok ? '' : result.message;
					}}>{m.demo_zoom_on_clicks()}</Button
				>
			{/if}
		</div>
		{#if error}<p role="alert">{error}</p>{/if}
		{#if cursor}
			<SelectRow
				label={m.video_editor_gpu_param_mode()}
				value={c.mode}
				options={[
					{ value: 'pointer', label: m.demo_pointer() },
					{ value: 'indicators', label: m.demo_indicators() },
					{ value: 'hidden', label: m.video_editor_record_cursor_never() }
				]}
				onchange={(mode) => update({ mode })}
			/>
			{#if c.mode !== 'hidden'}
				<NumberControl
					label={m.theme_editor_size()}
					value={c.size}
					min={1}
					max={3}
					step={0.1}
					unit="×"
					oncommit={(size) => update({ size })}
				/>
				<SelectRow
					label={m.demo_smoothing()}
					value={c.smoothing}
					options={[
						{ value: 'off', label: m.text_card_off() },
						{ value: 'gentle', label: m.demo_gentle() },
						{ value: 'smooth', label: m.video_editor_mask_convert_smooth() },
						{ value: 'quick', label: m.demo_quick() }
					]}
					onchange={(smoothing) => update({ smoothing })}
				/>
				<label class="flex min-h-7 items-center gap-2 [@media(pointer:coarse)]:min-h-11"
					><Checkbox
						checked={c.halo}
						onCheckedChange={(halo) => update({ halo })}
					/>{m.demo_halo()}</label
				>
				<label class="flex min-h-7 items-center gap-2 [@media(pointer:coarse)]:min-h-11"
					><Checkbox
						checked={c.clickRing}
						onCheckedChange={(clickRing) => update({ clickRing })}
					/>{m.demo_ring()}</label
				>
				<div class="flex items-center justify-between">
					{m.theme_editor_panel_color()}<ColorPicker
						label={m.theme_editor_panel_color()}
						value={c.color}
						variant="swatch"
						live={false}
						onChange={(color) => update({ color })}
					/>
				</div>
			{/if}
			{#each visiblePoints as point (point.id)}
				<div class="flex flex-wrap items-center justify-between gap-1">
					<label class="flex items-center gap-2"
						><Checkbox
							checked={!!point.click}
							onCheckedChange={(click) =>
								editorCommands.invoke('cursor.updatePoint', {
									itemId: item.id,
									pointId: point.id,
									click
								})}
						/>{m.demo_click()} · {point.time.toFixed(2)} s</label
					>
					<Button
						size="sm"
						variant="ghost"
						onclick={() =>
							editorCommands.invoke('cursor.removePoint', { itemId: item.id, pointId: point.id })}
						>{m.video_editor_path_delete_point()}</Button
					>
				</div>
			{/each}
			<Button
				size="sm"
				variant="ghost"
				onclick={() => editorCommands.invoke('cursor.remove', { itemId: item.id })}
				>{m.demo_remove_cursor()}</Button
			>
		{/if}
	</div>
</Section>
