<script lang="ts">
	import AppSelect from '#lib/components/app-select.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import {
		Disclosure as EditorDisclosure,
		SliderRow
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type {
		TextMotionEasing,
		TextMotionEffect,
		TextMotionOrder,
		TextMotionPresetId,
		TextMotionSlot,
		TextMotionUnit
	} from '#lib/video-editor/project/types.ts';
	import type { TimelineSnapshot } from '#lib/video-editor/timeline/commands/types.ts';
	import {
		createTextMotionEffect,
		getTextMotionPreset,
		TEXT_MOTION_IN_PRESETS,
		TEXT_MOTION_LOOP_PRESETS,
		TEXT_MOTION_OUT_PRESETS
	} from '#lib/video-editor/timeline/text-motion-presets.ts';
	import type { TextMotionPreset } from '#lib/video-editor/timeline/text-motion-types.ts';
	import {
		applyTextMotionToItems,
		beginTextMotionEdit,
		commitTextMotionEdit,
		removeTextMotionFromItems,
		updateTextMotionLive,
		type TextMotionEffectUpdate
	} from '#lib/video-editor/timeline/actions/text-motion.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import {
		getMaxOffsetFrames,
		getTextMotionTimelineBands
	} from '#lib/video-editor/timeline/text-motion-timeline.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		itemId,
		itemIds = [],
		onedit
	}: { itemId: string | null; itemIds?: string[]; onedit: () => void } = $props();
	const slots: readonly TextMotionSlot[] = ['in', 'out', 'loop'];
	const units: readonly TextMotionUnit[] = ['character', 'word', 'line', 'whole-clip'];
	const orders: readonly TextMotionOrder[] = ['forward', 'backward', 'center', 'random'];
	const easings: readonly TextMotionEasing[] = [
		'linear',
		'ease-in',
		'ease-out',
		'ease-in-out',
		'overshoot'
	];
	const catalog = {
		in: TEXT_MOTION_IN_PRESETS,
		out: TEXT_MOTION_OUT_PRESETS,
		loop: TEXT_MOTION_LOOP_PRESETS
	} satisfies Record<TextMotionSlot, readonly TextMotionPreset[]>;
	const selectedTextItems = $derived(
		[...new Set(itemId ? [itemId, ...itemIds] : itemIds)].flatMap((id) => {
			const item = timelineStore.itemById.get(id);
			return item?.type === 'text' ? [item] : [];
		})
	);
	const selectedTextIds = $derived(selectedTextItems.map((item) => item.id));
	const firstSpec = $derived(selectedTextItems[0]?.textMotion);
	const firstTextItem = $derived(selectedTextItems[0]);
	const appliedBands = $derived(firstTextItem ? getTextMotionTimelineBands(firstTextItem) : []);
	let editSnapshot = $state<TimelineSnapshot | null>(null);
	let editSlot = $state<TextMotionSlot | null>(null);

	const presetLabels = $derived<Record<TextMotionPresetId, string>>({
		typewriter: m.video_editor_text_motion_typewriter(),
		'fade-up': m.video_editor_text_motion_fade_up(),
		rise: m.video_editor_text_motion_rise(),
		cascade: m.video_editor_gpu_option_cascade(),
		pop: m.video_editor_text_motion_pop(),
		'blur-in': m.video_editor_text_motion_blur_in(),
		'slide-mask': m.video_editor_text_motion_slide_mask(),
		'wave-in': m.video_editor_text_motion_wave_in(),
		'fade-down': m.video_editor_text_motion_fade_down(),
		sink: m.video_editor_text_motion_sink(),
		'pop-out': m.video_editor_motion_pop_out(),
		'blur-out': m.video_editor_text_motion_blur_out(),
		'typewriter-erase': m.video_editor_text_motion_typewriter_erase(),
		pulse: m.common_pulse(),
		wave: m.image_editor_curve_wave(),
		shimmer: m.video_editor_text_motion_shimmer(),
		swing: m.video_editor_text_motion_swing()
	});
	const slotLabels = $derived<Record<TextMotionSlot, string>>({
		in: m.video_editor_text_motion_in(),
		out: m.video_editor_text_motion_out(),
		loop: m.video_editor_lottie_loop()
	});
	const unitLabels = $derived<Record<TextMotionUnit, string>>({
		character: m.video_editor_text_motion_character(),
		word: m.video_editor_text_motion_word(),
		line: m.video_editor_text_line(),
		'whole-clip': m.video_editor_text_motion_whole_clip()
	});
	const orderLabels = $derived<Record<TextMotionOrder, string>>({
		forward: m.video_editor_text_motion_forward(),
		backward: m.video_editor_text_motion_backward(),
		center: m.video_editor_text_motion_center(),
		random: m.video_editor_text_motion_random()
	});

	const easingLabels = $derived<Record<TextMotionEasing, string>>({
		linear: m.video_editor_easing_linear(),
		'ease-in': m.video_editor_easing_ease_in(),
		'ease-out': m.video_editor_easing_ease_out(),
		'ease-in-out': m.video_editor_keyframe_easing_in_out(),
		overshoot: m.video_editor_easing_overshoot()
	});

	function activeEffect(slot: TextMotionSlot): TextMotionEffect | undefined {
		return firstSpec?.[slot];
	}
	function maxOffsetFor(slot: TextMotionSlot): number {
		if (!firstTextItem || slot === 'loop') return 0;
		const bands = getTextMotionTimelineBands(firstTextItem);
		const band = bands.find((candidate) => candidate.slot === slot);
		return band ? getMaxOffsetFrames(band, bands) : 0;
	}
	function seekToBand(slot: TextMotionSlot): void {
		const band = appliedBands.find((candidate) => candidate.slot === slot);
		if (band) setCurrentFrame(band.fromFrame);
	}
	/** Shows the chosen motion, with a moment of still text around it. */
	function playMotion(slot: TextMotionSlot): void {
		const item = firstTextItem;
		const band = appliedBands.find((candidate) => candidate.slot === slot);
		if (!item || !band) return;
		const pause = Math.round(timelineStore.fps / 3);
		editorSession.previewRange({
			start: Math.max(item.from, band.fromFrame - pause),
			end: Math.min(item.from + item.durationInFrames, band.toFrame + pause)
		});
	}
	function togglePreset(slot: TextMotionSlot, preset: TextMotionPreset): void {
		if (activeEffect(slot)?.presetId === preset.id)
			removeTextMotionFromItems(selectedTextIds, slot);
		else {
			applyTextMotionToItems(
				selectedTextIds.map((id, index) => ({
					itemId: id,
					slot,
					effect: createTextMotionEffect(preset.id, index)
				}))
			);
			playMotion(slot);
		}
		onedit();
	}
	function beginEdit(slot: TextMotionSlot): void {
		if (!editSnapshot) {
			editSnapshot = beginTextMotionEdit();
			editSlot = slot;
		}
	}
	function liveEdit(slot: TextMotionSlot, update: TextMotionEffectUpdate): void {
		beginEdit(slot);
		updateTextMotionLive(selectedTextIds, slot, update);
	}
	function commitEdit(slot: TextMotionSlot, update?: TextMotionEffectUpdate): void {
		const before = editSnapshot ?? beginTextMotionEdit();
		if (update) updateTextMotionLive(selectedTextIds, slot, update);
		commitTextMotionEdit(before, editSlot ?? slot, selectedTextIds);
		editSnapshot = null;
		editSlot = null;
		onedit();
	}
	function numberValue(event: Event): number {
		// SAFETY: numberValue is only bound to range inputs; currentTarget is that HTMLInputElement.
		return Number((event.currentTarget as HTMLInputElement).value);
	}
</script>

{#if selectedTextItems.length > 0}
	<section class="text-motion-panel" aria-labelledby="text-motion-title">
		<header>
			<div>
				<h2 id="text-motion-title">{m.video_editor_text_motion_title()}</h2>
			</div>
			<span>{m.common_selected({ count: String(selectedTextItems.length) })}</span>
		</header>
		{#if appliedBands.length > 0}
			<div class="applied-row" data-testid="text-motion-applied">
				<h3>{m.video_editor_text_motion_applied()}</h3>
				<ul>
					{#each appliedBands as band (band.slot)}
						<li>
							<Tip label={m.video_editor_text_motion_seek_band({ name: slotLabels[band.slot] })}>
								{#snippet trigger(props)}
									<button
										{...props}
										type="button"
										aria-label={m.video_editor_text_motion_seek_band({
											name: slotLabels[band.slot]
										})}
										onclick={() => seekToBand(band.slot)}
										>{slotLabels[band.slot]} · {presetLabels[band.presetId]} · {band.durationFrames}f{#if band.offsetFrames}
											· +{band.offsetFrames}f{/if}</button
									>
								{/snippet}
							</Tip>
						</li>
					{/each}
				</ul>
			</div>
		{/if}
		<div class="slot-list">
			{#each slots as slot (slot)}
				{@const effect = activeEffect(slot)}
				<div class="slot-row" data-slot={slot}>
					<EditorDisclosure
						label={slotLabels[slot]}
						summary={effect ? presetLabels[effect.presetId] : undefined}
						class="rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2"
					>
						<div class="preset-grid border-t border-[var(--video-editor-border)] py-1.5">
							{#each catalog[slot] as preset (preset.id)}
								{@const active = effect?.presetId === preset.id}
								<button
									type="button"
									class:active
									aria-pressed={active}
									aria-label={active
										? m.media_upload_remove({ name: presetLabels[preset.id] })
										: presetLabels[preset.id]}
									onclick={() => togglePreset(slot, preset)}
									>{presetLabels[preset.id]}{active ? ' ×' : ''}</button
								>
							{/each}
						</div>
					</EditorDisclosure>
					{#if effect}
						<div class="controls mt-1.5">
							<SliderRow
								label={m.common_duration()}
								value={effect.durationFrames}
								min={1}
								max={90}
								step={1}
								precision={0}
								suffix="f"
								onValueChange={(value) => liveEdit(slot, { durationFrames: value })}
								onValueCommit={(value) => commitEdit(slot, { durationFrames: value })}
							/>
							{#if slot !== 'loop'}
								<SliderRow
									label={m.video_editor_gpu_param_offset()}
									value={effect.offsetFrames ?? 0}
									min={0}
									max={Math.max(0, maxOffsetFor(slot))}
									step={1}
									precision={0}
									suffix="f"
									onValueChange={(value) => liveEdit(slot, { offsetFrames: value })}
									onValueCommit={(value) => commitEdit(slot, { offsetFrames: value })}
								/>
							{/if}
							<SliderRow
								label={m.video_editor_text_motion_stagger()}
								value={effect.staggerFrames}
								min={0}
								max={30}
								step={1}
								precision={0}
								suffix="f"
								onValueChange={(value) => liveEdit(slot, { staggerFrames: value })}
								onValueCommit={(value) => commitEdit(slot, { staggerFrames: value })}
							/>
							<SliderRow
								label={m.video_editor_gpu_param_intensity()}
								value={effect.intensity}
								min={0}
								max={2}
								step={0.05}
								precision={0}
								displayScale={100}
								suffix="%"
								onValueChange={(value) => liveEdit(slot, { intensity: value })}
								onValueCommit={(value) => commitEdit(slot, { intensity: value })}
							/>
							<div class="select-row">
								<label class="col-span-2"
									>{m.common_easing()}<AppSelect
										size="xs"
										value={effect.easing}
										options={easings.map((easing) => ({
											value: easing,
											label: easingLabels[easing]
										}))}
										ariaLabel={m.common_easing()}
										onValueChange={(value) => {
											commitEdit(slot, { easing: value as TextMotionEasing });
											playMotion(slot);
										}}
										class="w-full"
									/></label
								>
								<label
									>{m.common_unit()}<AppSelect
										size="xs"
										value={effect.unit ?? getTextMotionPreset(effect.presetId).unit}
										options={units.map((unit) => ({ value: unit, label: unitLabels[unit] }))}
										ariaLabel={m.common_unit()}
										onValueChange={(value) => commitEdit(slot, { unit: value as TextMotionUnit })}
										class="w-full"
									/></label
								>
								<label
									>{m.common_order()}<AppSelect
										size="xs"
										value={effect.order}
										options={orders.map((order) => ({ value: order, label: orderLabels[order] }))}
										ariaLabel={m.common_order()}
										onValueChange={(value) => commitEdit(slot, { order: value as TextMotionOrder })}
										class="w-full"
									/></label
								>
							</div>
						</div>
					{/if}
				</div>
			{/each}
		</div>
	</section>
{/if}

<style>
	.text-motion-panel {
		border-bottom: 1px solid var(--video-editor-border);
		padding: 0.625rem 0.625rem 0.75rem;
		color: var(--video-editor-text);
	}
	header {
		display: flex;
		justify-content: space-between;
		gap: 0.5rem;
		align-items: center;
	}
	h2,
	h3 {
		margin: 0;
	}
	h2 {
		font-size: 0.75rem;
		font-weight: 600;
	}
	header > span {
		flex: none;
		border-radius: 999px;
		background: var(--video-editor-control);
		padding: 0.125rem 0.45rem;
		color: var(--video-editor-muted);
		font-size: 11px;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
	}
	.slot-list {
		display: flex;
		flex-direction: column;
		gap: 0.375rem;
		margin-top: 0.5rem;
	}
	.slot-row {
		min-width: 0;
	}
	.applied-row {
		margin-top: 0.75rem;
	}
	.applied-row ul {
		margin: 0.35rem 0 0;
		padding: 0;
		list-style: none;
		display: grid;
		gap: 0.25rem;
	}
	.applied-row li button {
		width: 100%;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.35rem;
		padding: 0.3rem 0.45rem;
		background: var(--video-editor-control);
		color: var(--video-editor-text);
		font-size: 0.75rem;
		text-align: left;
		font-variant-numeric: tabular-nums;
		cursor: pointer;
	}
	.applied-row li button:hover {
		border-color: var(--video-editor-focus-border);
	}
	h3 {
		margin-bottom: 0.35rem;
		color: var(--video-editor-muted);
		font-size: 0.75rem;
		font-weight: 650;
	}
	.preset-grid {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 0.25rem;
	}
	.preset-grid button {
		min-height: 1.75rem;
		overflow: hidden;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.35rem;
		padding: 0.25rem;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
		font-size: 0.75rem;
		line-height: 1.15;
		text-overflow: ellipsis;
		cursor: pointer;
	}
	.preset-grid button:hover {
		border-color: var(--video-editor-focus-border);
		color: var(--video-editor-text);
	}
	.preset-grid button.active {
		border-color: var(--video-editor-focus-border);
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.controls {
		display: grid;
		gap: 0.375rem;
		margin-top: 0.4rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.4rem;
		padding: 0.375rem;
		background: var(--video-editor-panel);
	}
	.controls label {
		display: grid;
		gap: 0.2rem;
		color: var(--video-editor-muted);
		font-size: 0.75rem;
	}
	.select-row {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.4rem;
	}
	button:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	@media (max-width: 24rem) {
		.preset-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
