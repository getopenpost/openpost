<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import {
		Disclosure,
		EditorSwitch,
		Section,
		SegmentedRow,
		SliderRow
	} from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import MotionPresetTile from './motion/motion-preset-tile.svelte';
	import MotionAppliedRow from './motion/motion-applied-row.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import type { AnimationPreset } from '#lib/video-editor/project/types.ts';
	import {
		applyMotionPreset,
		canApplyMotionPreset
	} from '#lib/video-editor/timeline/actions/motion-presets.ts';
	import {
		MOTION_PRESET_CATEGORIES,
		MOTION_PRESETS,
		type MotionPreset,
		type MotionPresetCategory,
		type MotionPresetId
	} from '#lib/video-editor/timeline/motion-presets.ts';
	import {
		applyMotionPresetAsLayers,
		removeMotionLayerFromItems,
		setMotionLayerEnabled
	} from '#lib/video-editor/timeline/actions/motion-layers.ts';
	import { trimAnimationToItemBounds } from '#lib/video-editor/timeline/actions/trimmed-keyframes.ts';
	import { countTrimmedKeyframes } from '#lib/video-editor/timeline/trimmed-keyframes.ts';
	import {
		animationKeyframeApplications,
		clearManualKeyframesForItems,
		manualKeyframeSummary,
		removeAnimationKeyframeApplication
	} from '#lib/video-editor/timeline/actions/keyframes.ts';
	import SavedAnimationLibrary from './saved-animation-library.svelte';

	let {
		itemId,
		itemIds = [],
		frameWidth,
		frameHeight,
		fps,
		animationPresets = [],
		defaultPresetsOpen = true,
		onsavepreset = () => {},
		ondeletepreset = () => {},
		onmotionclip,
		onedit
	}: {
		itemId: string | null;
		itemIds?: string[];
		frameWidth: number;
		frameHeight: number;
		fps: number;
		animationPresets?: AnimationPreset[];
		defaultPresetsOpen?: boolean;
		onsavepreset?: (preset: AnimationPreset) => void;
		ondeletepreset?: (presetId: string) => void;
		/** Nests the selection into an animated scene, or opens the selected one. */
		onmotionclip?: () => void;
		onedit: () => void;
	} = $props();

	const application = $derived(editorSession.motionPresetApplication);
	const mode = $derived(application.mode);
	const durationScale = $derived(application.settings.durationScale);
	const intensityScale = $derived(application.settings.intensityScale);
	const staggerFrames = $derived(application.settings.staggerFrames);
	let status = $state('');
	let searchQuery = $state('');
	let compatibleOnly = $state(false);

	const selectedIds = $derived(itemId ? [...new Set([itemId, ...itemIds])].filter(Boolean) : []);
	const selectedItems = $derived(
		selectedIds.flatMap((id) => {
			const item = timelineStore.itemById.get(id);
			return item ? [item] : [];
		})
	);
	const selectedItem = $derived(selectedItems[0]);
	const selectedAppliedItems = $derived(selectedItem ? [selectedItem] : []);
	const selectedAppliedIds = $derived(selectedItem ? [selectedItem.id] : []);
	const additiveLayers = $derived(() => {
		const map = new Map<
			string,
			{ id: string; name: string; enabled: boolean; sourcePresetId: string }
		>();
		for (const item of selectedItems) {
			for (const layer of item.motionLayers ?? []) {
				if (!map.has(layer.id)) map.set(layer.id, layer);
			}
		}
		return [...map.values()].toSorted((a, b) => a.name.localeCompare(b.name));
	});
	const generatedApplications = $derived(animationKeyframeApplications(selectedAppliedItems));
	const manualSummary = $derived(manualKeyframeSummary(selectedAppliedItems));
	const hasAppliedAnimation = $derived(
		generatedApplications.length > 0 ||
			manualSummary.keyframeCount > 0 ||
			additiveLayers().length > 0
	);
	/** Text motion is a second set of animations on the same title, and "Replace" leaves it alone. */
	const hasTextMotion = $derived(
		selectedItems.some(
			(item) =>
				item.type === 'text' &&
				Boolean(item.textMotion?.in || item.textMotion?.out || item.textMotion?.loop)
		)
	);
	const selectedIsMotionClip = $derived(
		selectedItems.length === 1 && Boolean(selectedItems[0]?.compositionId)
	);
	const parkedKeyframeCount = $derived(
		selectedItems.reduce((count, item) => count + countTrimmedKeyframes(item), 0)
	);

	const labels = $derived<Record<MotionPresetId, string>>({
		'fade-in': m.video_editor_motion_fade_in(),
		'slide-in-left': m.video_editor_motion_slide_in_left(),
		'slide-in-right': m.video_editor_motion_slide_in_right(),
		'slide-in-up': m.video_editor_motion_slide_in_up(),
		'slide-in-down': m.video_editor_motion_slide_in_down(),
		'pop-in': m.video_editor_motion_pop_in(),
		'zoom-in': m.common_zoom_in(),
		'spin-in': m.video_editor_motion_spin_in(),
		'bounce-in': m.video_editor_motion_bounce_in(),
		'fade-out': m.video_editor_motion_fade_out(),
		'slide-out-left': m.video_editor_motion_slide_out_left(),
		'slide-out-right': m.video_editor_motion_slide_out_right(),
		'slide-out-up': m.video_editor_motion_slide_out_up(),
		'slide-out-down': m.video_editor_motion_slide_out_down(),
		'pop-out': m.video_editor_motion_pop_out(),
		'zoom-out': m.common_zoom_out(),
		pulse: m.common_pulse(),
		shake: m.video_editor_motion_shake(),
		wobble: m.video_editor_motion_wobble(),
		flash: m.video_editor_motion_flash()
	});

	const categoryLabels = $derived<Record<MotionPresetCategory, string>>({
		entrance: m.video_editor_motion_entrance(),
		exit: m.common_exit(),
		emphasis: m.video_editor_motion_emphasis()
	});

	function presetsFor(category: MotionPresetCategory): MotionPreset[] {
		const query = searchQuery.trim().toLocaleLowerCase();
		return MOTION_PRESETS.filter(
			(preset) =>
				preset.category === category &&
				(!query || labels[preset.id].toLocaleLowerCase().includes(query)) &&
				(!compatibleOnly || disabledReason(preset) === null)
		);
	}

	function disabledReason(preset: MotionPreset): string | null {
		if (selectedItems.length === 0) return m.video_editor_motion_select_clip();
		if (selectedItems.some((item) => !canApplyMotionPreset(item, preset))) {
			return m.video_editor_motion_incompatible();
		}
		return null;
	}

	function applyPreset(preset: MotionPreset): void {
		const reason = disabledReason(preset);
		if (reason) {
			status = reason;
			return;
		}
		const result = applyMotionPreset({
			itemIds: selectedIds,
			presetId: preset.id,
			mode,
			frameWidth,
			frameHeight,
			fps,
			presetName: labels[preset.id],
			settings: { durationScale, intensityScale, staggerFrames }
		});
		if (result.ok) {
			status =
				selectedItems.length === 1
					? m.video_editor_motion_applied_one({ name: labels[preset.id] })
					: m.video_editor_motion_applied({
							name: labels[preset.id],
							count: String(selectedItems.length)
						});
			onedit();
			return;
		}
		status =
			result.reason === 'transition-blocked'
				? m.video_editor_motion_transition_blocked()
				: result.reason === 'no-change'
					? m.video_editor_motion_no_change()
					: m.video_editor_motion_incompatible();
	}

	function applyPresetAsLayer(preset: MotionPreset): void {
		const reason = disabledReason(preset);
		if (reason) {
			status = reason;
			return;
		}
		const applied = applyMotionPresetAsLayers({
			itemIds: selectedIds,
			presetId: preset.id,
			frameWidth,
			frameHeight,
			fps,
			durationScale,
			intensityScale,
			staggerFrames
		});
		if (applied > 0) {
			status = m.video_editor_motion_layer_applied({
				name: labels[preset.id],
				count: String(applied)
			});
			onedit();
			return;
		}
		status = m.video_editor_motion_no_change();
	}

	function toggleLayer(layerId: string, enabled: boolean): void {
		const updated = setMotionLayerEnabled(selectedIds, layerId, enabled);
		if (updated > 0) onedit();
	}

	function removeLayer(layerId: string): void {
		const removed = removeMotionLayerFromItems(selectedIds, layerId);
		if (removed > 0) {
			status = m.video_editor_motion_layer_removed();
			onedit();
		}
	}

	function clearManualKeyframes(): void {
		const result = clearManualKeyframesForItems(selectedAppliedIds);
		if (result.keyframesRemoved === 0) return;
		status = m.video_editor_motion_keyframes_cleared({
			count: String(result.keyframesRemoved)
		});
		onedit();
	}

	function navigateToItemFrame(relativeFrame: number): void {
		if (!selectedItem) return;
		editorSession.pausePlayback();
		setCurrentFrame(
			selectedItem.from +
				Math.max(0, Math.min(selectedItem.durationInFrames - 1, Math.round(relativeFrame)))
		);
	}

	function removeGeneratedApplication(applicationId: string): void {
		const result = removeAnimationKeyframeApplication(selectedAppliedIds, applicationId);
		if (result.keyframesRemoved === 0) return;
		status = m.video_editor_motion_keyframes_cleared({
			count: String(result.keyframesRemoved)
		});
		onedit();
	}

	function trimAnimation(): void {
		const result = trimAnimationToItemBounds(selectedIds);
		if (result.ok) {
			status = m.video_editor_motion_trim_success({ count: String(result.removedCount) });
			onedit();
			return;
		}
		status =
			result.reason === 'transition-blocked'
				? m.video_editor_motion_trim_transition_blocked()
				: m.video_editor_motion_trim_no_change();
	}

	function modeLabel(): string {
		return mode === 'replace' ? m.common_replace() : m.common_add();
	}

	function tileTitle(preset: MotionPreset): string {
		return (
			disabledReason(preset) ??
			m.video_editor_motion_tile_hint({ mode: modeLabel(), name: labels[preset.id] })
		);
	}

	function applyTile(preset: MotionPreset, asLayer: boolean): void {
		if (asLayer) applyPresetAsLayer(preset);
		else applyPreset(preset);
	}

	let optionsOpen = $state(false);
	const optionsSummary = $derived(
		durationScale === 1 && intensityScale === 1 && staggerFrames === 0
			? undefined
			: m.video_editor_motion_options_changed()
	);
</script>

{#snippet textMotionNote()}
	<p class="text-xs text-[var(--video-editor-muted)]">{m.video_editor_motion_with_text_motion()}</p>
{/snippet}

<div class="flex flex-col" data-motion-panel>
	{#if hasAppliedAnimation}
		<Section id="inspector.motion.applied" label={m.video_editor_motion_applied_title()}>
			{#if hasTextMotion}
				<div class="px-2.5">{@render textMotionNote()}</div>
			{/if}
			<div class="flex flex-col divide-y divide-[var(--video-editor-border)] px-2.5 pb-1.5">
				{#each generatedApplications as application (application.applicationId)}
					<MotionAppliedRow
						{application}
						itemIds={selectedAppliedIds}
						{fps}
						onjump={navigateToItemFrame}
						onremove={() => removeGeneratedApplication(application.applicationId)}
						{onedit}
					/>
				{/each}
				{#if manualSummary.keyframeCount > 0}
					<div class="flex min-w-0 items-center gap-1 py-1">
						<button
							type="button"
							class="min-w-0 flex-1 truncate rounded px-0.5 text-start text-xs hover:text-[var(--video-editor-primary)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							disabled={manualSummary.firstFrame === null}
							onclick={() => navigateToItemFrame(manualSummary.firstFrame ?? 0)}
						>
							<span class="font-medium">{m.video_editor_motion_manual_keyframes()}</span>
							<span class="text-[var(--video-editor-muted)]">
								·
								{m.video_editor_clear_keyframes_affected({
									count: String(manualSummary.keyframeCount)
								})}
							</span>
						</button>
						<Button size="xs" variant="ghost" onclick={clearManualKeyframes}>
							{m.common_remove()}
						</Button>
					</div>
				{/if}
				{#each additiveLayers() as layer (layer.id)}
					<div class="flex min-w-0 items-center gap-2 py-1">
						<EditorSwitch
							checked={layer.enabled}
							label={m.video_editor_motion_layer_toggle_named({ name: layer.name })}
							onchange={(checked) => toggleLayer(layer.id, checked)}
						/>
						<span class="min-w-0 flex-1 truncate text-xs">{layer.name}</span>
						<Button
							size="xs"
							variant="ghost"
							aria-label={m.video_editor_motion_layer_remove_named({ name: layer.name })}
							onclick={() => removeLayer(layer.id)}
						>
							{m.common_remove()}
						</Button>
					</div>
				{/each}
			</div>
		</Section>
	{/if}

	<Section
		id="inspector.motion.presets"
		label={m.video_editor_motion_title()}
		defaultOpen={defaultPresetsOpen}
	>
		<div class="flex flex-col gap-1.5 px-2.5 pb-2">
			{#if hasTextMotion && !hasAppliedAnimation}{@render textMotionNote()}{/if}
			<div class="flex min-w-0 items-center gap-1.5">
				<label class="relative min-w-0 flex-1">
					<span class="sr-only">{m.video_editor_motion_search()}</span>
					<ThemeIcon
						role="search"
						class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--video-editor-muted)]"
					/>
					<Input
						type="search"
						bind:value={searchQuery}
						placeholder={m.video_editor_motion_search()}
						aria-label={m.video_editor_motion_search()}
						class="h-7 min-h-0 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] ps-7 text-xs md:text-xs"
					/>
				</label>
				<Button
					size="xs"
					variant={compatibleOnly ? 'secondary' : 'ghost'}
					aria-pressed={compatibleOnly}
					onclick={() => (compatibleOnly = !compatibleOnly)}
				>
					{m.video_editor_motion_compatible_only()}
				</Button>
			</div>
			<SegmentedRow
				label={m.video_editor_motion_when_applied()}
				tooltip={mode === 'replace'
					? m.video_editor_motion_replace_hint()
					: m.video_editor_motion_add_hint()}
				value={mode}
				options={[
					{ value: 'replace', label: m.common_replace() },
					{ value: 'add', label: m.common_add() }
				]}
				onchange={(next) => (application.mode = next)}
			/>
			<Disclosure
				label={m.video_editor_motion_options()}
				summary={optionsSummary}
				bind:open={optionsOpen}
			>
				<SliderRow
					label={m.common_duration()}
					value={durationScale}
					min={0.25}
					max={3}
					step={0.05}
					precision={0}
					displayScale={100}
					suffix="%"
					onValueChange={(value) => (application.settings.durationScale = value)}
					onValueCommit={(value) => (application.settings.durationScale = value)}
				/>
				<SliderRow
					label={m.video_editor_gpu_param_intensity()}
					value={intensityScale}
					min={0}
					max={2}
					step={0.05}
					precision={0}
					displayScale={100}
					suffix="%"
					onValueChange={(value) => (application.settings.intensityScale = value)}
					onValueCommit={(value) => (application.settings.intensityScale = value)}
				/>
				<SliderRow
					label={m.video_editor_motion_stagger()}
					value={staggerFrames}
					min={0}
					max={30}
					step={1}
					precision={0}
					onValueChange={(value) => (application.settings.staggerFrames = value)}
					onValueCommit={(value) => (application.settings.staggerFrames = value)}
				/>
			</Disclosure>
			{#each MOTION_PRESET_CATEGORIES as category (category)}
				{@const visiblePresets = presetsFor(category)}
				{#if visiblePresets.length > 0}
					<section class="flex flex-col gap-1" aria-labelledby={`motion-category-${category}`}>
						<h3
							id={`motion-category-${category}`}
							class="pt-1 text-xs font-medium text-[var(--video-editor-muted)]"
						>
							{categoryLabels[category]}
						</h3>
						<div class="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-1.5">
							{#each visiblePresets as preset (preset.id)}
								<MotionPresetTile
									{preset}
									label={labels[preset.id]}
									title={tileTitle(preset)}
									disabled={disabledReason(preset) !== null}
									onapply={(asLayer) => applyTile(preset, asLayer)}
								/>
							{/each}
						</div>
					</section>
				{/if}
			{/each}
			{#if MOTION_PRESET_CATEGORIES.every((category) => presetsFor(category).length === 0)}
				<p class="py-2 text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_motion_no_results()}
				</p>
			{/if}
			<p class="sr-only" aria-live="polite">{status}</p>
		</div>
	</Section>

	{#if parkedKeyframeCount > 0}
		<div class="flex items-start gap-2 px-2.5 py-2">
			<p class="min-w-0 flex-1 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_motion_trim_description({ count: String(parkedKeyframeCount) })}
			</p>
			<Button size="xs" variant="outline" onclick={trimAnimation}>
				{m.video_editor_motion_trim_action()}
			</Button>
		</div>
	{/if}

	<SavedAnimationLibrary
		{itemId}
		{itemIds}
		presets={animationPresets}
		{mode}
		query={searchQuery}
		{compatibleOnly}
		showFilters={false}
		{onsavepreset}
		{ondeletepreset}
		{onedit}
	/>

	{#if onmotionclip}
		<div class="flex items-center border-t border-[var(--video-editor-border)] px-2.5 py-2.5">
			<Button size="xs" variant="outline" class="w-full" onclick={onmotionclip}>
				{selectedIsMotionClip ? m.video_editor_sequence_open() : m.video_editor_create_compound()}
			</Button>
		</div>
	{/if}
</div>
