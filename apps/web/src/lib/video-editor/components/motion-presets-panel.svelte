<script lang="ts">
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import { SliderRow } from '$lib/components/editor-density';
	import { m } from '$lib/paraglide/messages';
	import { ThemeIcon, ProtectedIcon } from '$lib/themes/icons';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { setCurrentFrame } from '$lib/video-editor/timeline/actions/items';
	import type { AnimationPreset } from '$lib/video-editor/project/types';
	import {
		applyMotionPreset,
		canApplyMotionPreset
	} from '$lib/video-editor/timeline/actions/motion-presets';
	import {
		MOTION_PRESET_CATEGORIES,
		MOTION_PRESETS,
		type MotionPreset,
		type MotionPresetCategory,
		type MotionPresetId
	} from '$lib/video-editor/timeline/motion-presets';
	import {
		applyMotionPresetAsLayers,
		removeMotionLayerFromItems,
		setMotionLayerEnabled
	} from '$lib/video-editor/timeline/actions/motion-layers';
	import { trimAnimationToItemBounds } from '$lib/video-editor/timeline/actions/trimmed-keyframes';
	import { countTrimmedKeyframes } from '$lib/video-editor/timeline/trimmed-keyframes';
	import {
		animationKeyframeApplications,
		clearManualKeyframesForItems,
		manualKeyframeSummary,
		removeAnimationKeyframeApplication
	} from '$lib/video-editor/timeline/actions/keyframes';
	import SavedAnimationLibrary from './saved-animation-library.svelte';

	let {
		itemId,
		itemIds = [],
		frameWidth,
		frameHeight,
		fps,
		animationPresets = [],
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
		'zoom-in': m.video_editor_motion_zoom_in(),
		'spin-in': m.video_editor_motion_spin_in(),
		'bounce-in': m.video_editor_motion_bounce_in(),
		'fade-out': m.video_editor_motion_fade_out(),
		'slide-out-left': m.video_editor_motion_slide_out_left(),
		'slide-out-right': m.video_editor_motion_slide_out_right(),
		'slide-out-up': m.video_editor_motion_slide_out_up(),
		'slide-out-down': m.video_editor_motion_slide_out_down(),
		'pop-out': m.video_editor_motion_pop_out(),
		'zoom-out': m.video_editor_motion_zoom_out(),
		pulse: m.video_editor_motion_pulse(),
		shake: m.video_editor_motion_shake(),
		wobble: m.video_editor_motion_wobble(),
		flash: m.video_editor_motion_flash()
	});

	const categoryLabels = $derived<Record<MotionPresetCategory, string>>({
		entrance: m.video_editor_motion_entrance(),
		exit: m.video_editor_motion_exit(),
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
			status = m.video_editor_motion_applied({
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
		return mode === 'replace' ? m.video_editor_motion_replace() : m.video_editor_motion_add();
	}
</script>

<section class="motion-panel" aria-labelledby="motion-panel-title">
	<div class="motion-heading">
		<div>
			<h2 id="motion-panel-title">{m.video_editor_motion_title()}</h2>
			<p>{m.video_editor_motion_description()}</p>
		</div>
		<span class="selection-count"
			>{m.video_editor_motion_selected({ count: String(selectedItems.length) })}</span
		>
	</div>

	{#if onmotionclip}
		<section class="motion-clip-card">
			<ProtectedIcon icon="editor-layers" />
			<div>
				<h3>{m.video_editor_motion_clip_title()}</h3>
				<p>
					{selectedIsMotionClip
						? m.video_editor_motion_clip_open_hint()
						: m.video_editor_motion_clip_create_hint()}
				</p>
				<button type="button" onclick={onmotionclip}>
					{#if selectedIsMotionClip}
						<ThemeIcon role="external-link" />
						{m.video_editor_sequence_open()}
					{:else}
						<ProtectedIcon icon="editor-layers" />
						{m.video_editor_create_compound()}
					{/if}
				</button>
			</div>
		</section>
	{/if}

	<div class="motion-search-row">
		<label class="motion-search">
			<span class="sr-only">{m.video_editor_motion_search()}</span>
			<ThemeIcon role="search" />
			<Input
				type="search"
				bind:value={searchQuery}
				placeholder={m.video_editor_motion_search()}
				aria-label={m.video_editor_motion_search()}
				class="h-8 min-h-0 border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] ps-7 pe-8 text-xs"
			/>
			{#if searchQuery}
				<button
					type="button"
					class="motion-search-clear"
					aria-label={m.video_editor_motion_search_clear()}
					onclick={() => (searchQuery = '')}
				>
					<ThemeIcon role="close" />
				</button>
			{/if}
		</label>
		<button
			type="button"
			class="compatibility-filter"
			class:active={compatibleOnly}
			aria-pressed={compatibleOnly}
			title={m.video_editor_motion_compatible_only_hint()}
			onclick={() => (compatibleOnly = !compatibleOnly)}
		>
			<ThemeIcon role="filter" />
			{m.video_editor_motion_compatible_only()}
		</button>
	</div>

	{#if hasAppliedAnimation}
		<section class="motion-applied" aria-labelledby="motion-applied-title">
			<h3 id="motion-applied-title">{m.video_editor_motion_applied_title()}</h3>
			<div class="applied-list">
				{#each generatedApplications as application (application.applicationId)}
					<div class="applied-row">
						<button
							type="button"
							class="applied-row-content"
							onclick={() => navigateToItemFrame(application.firstFrame)}
						>
							<strong>{application.presetName}</strong>
							<span
								>{m.video_editor_motion_preset_keyframes_summary({
									keyframes: String(application.keyframeCount),
									properties: String(application.propertyCount)
								})}</span
							>
						</button>
						<button
							type="button"
							aria-label={m.video_editor_motion_layer_remove_named({
								name: application.presetName
							})}
							onclick={() => removeGeneratedApplication(application.applicationId)}
						>
							{m.video_editor_motion_layer_remove()}
						</button>
					</div>
				{/each}
				{#if manualSummary.keyframeCount > 0}
					<div class="applied-row">
						<button
							type="button"
							class="applied-row-content"
							disabled={manualSummary.firstFrame === null}
							onclick={() => navigateToItemFrame(manualSummary.firstFrame ?? 0)}
						>
							<strong>{m.video_editor_motion_manual_keyframes()}</strong>
							<span
								>{m.video_editor_clear_keyframes_affected({
									count: String(manualSummary.keyframeCount)
								})}</span
							>
						</button>
						<button type="button" onclick={clearManualKeyframes}>
							{m.video_editor_clear_keyframes_confirm({
								count: String(manualSummary.keyframeCount)
							})}
						</button>
					</div>
				{/if}
				{#each additiveLayers() as layer (layer.id)}
					<div class="applied-row">
						<label>
							<Checkbox
								checked={layer.enabled}
								aria-label={m.video_editor_motion_layer_toggle_named({ name: layer.name })}
								onCheckedChange={(checked) => toggleLayer(layer.id, checked === true)}
							/>
							<span>{layer.name}</span>
						</label>
						<button
							type="button"
							aria-label={m.video_editor_motion_layer_remove_named({ name: layer.name })}
							onclick={() => removeLayer(layer.id)}
						>
							{m.video_editor_motion_layer_remove()}
						</button>
					</div>
				{/each}
			</div>
		</section>
	{/if}

	<div class="mode-control" role="group" aria-label={m.video_editor_motion_apply_mode()}>
		<button
			type="button"
			class:active={mode === 'replace'}
			aria-pressed={mode === 'replace'}
			onclick={() => (application.mode = 'replace')}
		>
			{m.video_editor_motion_replace()}
		</button>
		<button
			type="button"
			class:active={mode === 'add'}
			aria-pressed={mode === 'add'}
			onclick={() => (application.mode = 'add')}
		>
			{m.video_editor_motion_add()}
		</button>
	</div>
	<p class="mode-hint">
		{mode === 'replace' ? m.video_editor_motion_replace_hint() : m.video_editor_motion_add_hint()}
	</p>

	<div class="generator-controls">
		<SliderRow
			label={m.video_editor_motion_duration()}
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
			label={m.video_editor_motion_intensity()}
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
	</div>

	<div class="preset-library">
		{#each MOTION_PRESET_CATEGORIES as category}
			{@const visiblePresets = presetsFor(category)}
			{#if visiblePresets.length > 0}
				<section class="preset-group" aria-labelledby={`motion-category-${category}`}>
					<h3 id={`motion-category-${category}`}>{categoryLabels[category]}</h3>
					<div class="preset-grid">
						{#each visiblePresets as preset (preset.id)}
							{@const reason = disabledReason(preset)}
							<div class="preset-tile-wrap">
								<button
									type="button"
									class="preset-tile"
									disabled={reason !== null}
									title={reason ??
										m.video_editor_motion_apply_named({
											mode: modeLabel(),
											name: labels[preset.id]
										})}
									aria-label={m.video_editor_motion_apply_named({
										mode: modeLabel(),
										name: labels[preset.id]
									})}
									data-kind={preset.thumbnail.kind}
									data-loop={preset.thumbnail.loop ?? true}
									data-category={preset.category}
									data-angle={preset.thumbnail.angle ?? 0}
									data-direction={preset.thumbnail.direction ?? 1}
									onclick={() => applyPreset(preset)}
								>
									<span class="thumbnail" aria-hidden="true">
										<span class="motion-glyph"></span>
										<span class="motion-origin"></span>
									</span>
									<span>{labels[preset.id]}</span>
								</button>
								<button
									type="button"
									class="layer-add-btn"
									disabled={reason !== null}
									aria-label={m.video_editor_motion_add_layer_named({ name: labels[preset.id] })}
									title={reason ??
										m.video_editor_motion_add_layer_named({ name: labels[preset.id] })}
									onclick={() => applyPresetAsLayer(preset)}
								>
									{m.video_editor_motion_add_layer()}
								</button>
							</div>
						{/each}
					</div>
				</section>
			{/if}
		{/each}
	</div>
	{#if MOTION_PRESET_CATEGORIES.every((category) => presetsFor(category).length === 0)}
		<p class="motion-no-results">{m.video_editor_motion_no_results()}</p>
	{/if}

	{#if parkedKeyframeCount > 0}
		<section class="motion-utility trim-utility" aria-labelledby="trim-animation-title">
			<div>
				<strong id="trim-animation-title">{m.video_editor_motion_trim_title()}</strong>
				<p>{m.video_editor_motion_trim_description({ count: String(parkedKeyframeCount) })}</p>
			</div>
			<button type="button" class="secondary" onclick={trimAnimation}>
				{m.video_editor_motion_trim_action()}
			</button>
		</section>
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

	<p class="motion-status" aria-live="polite">{status}</p>
</section>

<style>
	.motion-panel {
		margin-top: 0.5rem;
		border-top: 1px solid var(--video-editor-border);
		padding-top: 0.75rem;
		color: var(--video-editor-text);
	}
	.motion-heading {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.75rem;
	}
	h2,
	h3,
	p {
		margin: 0;
	}
	h2 {
		font-size: 0.75rem;
		font-weight: 650;
		letter-spacing: 0.01em;
	}
	.motion-heading p,
	.mode-hint,
	.motion-status {
		margin-top: 0.2rem;
		font-size: 0.625rem;
		line-height: 1.4;
		color: var(--video-editor-muted);
	}
	.selection-count {
		flex: none;
		border: 1px solid var(--video-editor-border);
		border-radius: 999px;
		padding: 0.15rem 0.4rem;
		font-size: 0.5625rem;
		color: var(--video-editor-muted);
	}
	.motion-clip-card {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		gap: 0.55rem;
		margin-top: 0.65rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.45rem;
		padding: 0.55rem;
		background: color-mix(in oklch, var(--video-editor-panel) 80%, transparent);
	}
	.motion-clip-card > :global(svg) {
		width: 1rem;
		height: 1rem;
		color: var(--video-editor-primary);
	}
	.motion-clip-card h3 {
		font-size: 0.625rem;
		font-weight: 700;
	}
	.motion-clip-card p {
		margin-top: 0.15rem;
		font-size: 0.55rem;
		line-height: 1.4;
		color: var(--video-editor-muted);
	}
	.motion-clip-card button {
		display: flex;
		min-height: 1.75rem;
		align-items: center;
		gap: 0.3rem;
		margin-top: 0.45rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.32rem;
		padding: 0.25rem 0.5rem;
		background: var(--video-editor-control);
		color: var(--video-editor-text);
		font-size: 0.55rem;
		font-weight: 700;
		cursor: pointer;
	}
	.motion-clip-card button :global(svg) {
		width: 0.75rem;
		height: 0.75rem;
	}
	.motion-clip-card button:hover {
		background: var(--video-editor-control-hover);
	}
	.motion-clip-card button:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.motion-search-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.35rem;
		margin-top: 0.65rem;
	}
	.motion-search {
		position: relative;
		min-width: 0;
	}
	.motion-search > :global(svg:first-of-type) {
		position: absolute;
		top: 50%;
		left: 0.5rem;
		z-index: 1;
		width: 0.8rem;
		height: 0.8rem;
		transform: translateY(-50%);
		color: var(--video-editor-muted);
	}
	.motion-search-clear {
		position: absolute;
		top: 50%;
		right: 0.25rem;
		display: grid;
		width: 1.5rem;
		height: 1.5rem;
		place-items: center;
		border: 0;
		border-radius: 0.25rem;
		background: transparent;
		transform: translateY(-50%);
		color: var(--video-editor-muted);
		cursor: pointer;
	}
	.motion-search-clear :global(svg),
	.compatibility-filter :global(svg) {
		width: 0.75rem;
		height: 0.75rem;
	}
	.compatibility-filter {
		display: flex;
		min-height: 2rem;
		align-items: center;
		gap: 0.3rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.35rem;
		padding: 0.3rem 0.45rem;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
		font-size: 0.55rem;
		font-weight: 650;
		cursor: pointer;
	}
	.compatibility-filter.active {
		border-color: var(--video-editor-focus-border);
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.motion-applied {
		display: grid;
		gap: 0.4rem;
		margin-top: 0.65rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.45rem;
		padding: 0.5rem;
		background: color-mix(in oklch, var(--video-editor-panel) 80%, transparent);
	}
	.motion-applied > h3 {
		font-size: 0.55rem;
		font-weight: 750;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--video-editor-muted);
	}
	.applied-list {
		display: grid;
		gap: 0.3rem;
	}
	.applied-row {
		display: flex;
		min-height: 2rem;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		border-radius: 0.32rem;
		padding: 0.3rem 0.4rem;
		background: var(--video-editor-panel);
	}
	.applied-row > label,
	.applied-row-content {
		display: flex;
		min-width: 0;
		min-height: 2rem;
		align-items: center;
		gap: 0.35rem;
	}
	.applied-row strong,
	.applied-row label > span {
		overflow: hidden;
		font-size: 0.6rem;
		font-weight: 650;
		color: var(--video-editor-text);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.applied-row-content > span {
		font-size: 0.5rem;
		color: var(--video-editor-muted);
	}
	.applied-row button {
		flex: none;
		min-height: 1.55rem;
		border: 0;
		border-radius: 0.28rem;
		padding: 0.2rem 0.4rem;
		background: transparent;
		color: var(--video-editor-danger);
		font-size: 0.53rem;
		cursor: pointer;
	}
	.applied-row .applied-row-content {
		flex: 1;
		justify-content: flex-start;
		min-width: 0;
		padding: 0.2rem;
		color: inherit;
		text-align: left;
	}
	.applied-row .applied-row-content:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
	}
	.applied-row .applied-row-content:disabled {
		cursor: default;
	}
	.applied-row button:hover,
	.motion-search-clear:hover {
		background: color-mix(in oklch, var(--video-editor-danger) 12%, transparent);
		color: var(--video-editor-danger);
	}
	.applied-row button:focus-visible,
	.motion-search-clear:focus-visible,
	.compatibility-filter:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.mode-control {
		display: grid;
		grid-template-columns: 1fr 1fr;
		margin-top: 0.6rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.4rem;
		padding: 0.15rem;
		background: var(--video-editor-control);
	}
	.mode-control button {
		min-height: 1.75rem;
		border: 0;
		border-radius: 0.28rem;
		background: transparent;
		color: var(--video-editor-muted);
		font-size: 0.625rem;
		font-weight: 600;
		cursor: pointer;
	}
	.mode-control button.active {
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.mode-control button:focus-visible,
	.preset-tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.generator-controls {
		display: grid;
		gap: 0.45rem;
		margin-top: 0.65rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.45rem;
		padding: 0.55rem;
		background: color-mix(in oklch, var(--video-editor-panel) 70%, transparent);
	}
	.preset-library {
		display: grid;
		gap: 0.8rem;
		margin-top: 0.8rem;
	}
	.motion-utility {
		display: grid;
		gap: 0.5rem;
		margin-top: 0.65rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.45rem;
		padding: 0.55rem;
		background: color-mix(in oklch, var(--video-editor-panel) 72%, transparent);
	}
	.motion-utility strong {
		font-size: 0.625rem;
		color: var(--video-editor-text);
	}
	.motion-utility p {
		margin-top: 0.14rem;
		font-size: 0.5625rem;
		line-height: 1.4;
		color: var(--video-editor-muted);
	}
	.motion-utility button {
		min-height: 1.8rem;
		border-radius: 0.34rem;
		padding: 0.3rem 0.55rem;
		font-size: 0.6rem;
		font-weight: 700;
		cursor: pointer;
	}
	.motion-utility button.secondary {
		border: 1px solid var(--video-editor-border);
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
	}
	.motion-utility button:hover {
		filter: brightness(1.1);
	}
	.motion-utility button:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.trim-utility {
		margin-top: 0.75rem;
		border-color: var(--video-editor-border);
		background: color-mix(in oklch, var(--video-editor-panel) 72%, transparent);
	}
	.trim-utility strong {
		color: var(--video-editor-text);
	}
	.trim-utility p {
		color: var(--video-editor-muted);
	}
	.preset-group h3 {
		margin-bottom: 0.4rem;
		font-size: 0.5625rem;
		font-weight: 700;
		letter-spacing: 0.09em;
		text-transform: uppercase;
		color: var(--video-editor-muted);
	}
	.preset-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 0.35rem;
	}
	.preset-tile {
		display: flex;
		min-width: 0;
		min-height: 4.15rem;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.35rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.4rem;
		padding: 0.35rem;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
		font-size: 0.55rem;
		line-height: 1.15;
		text-align: center;
		cursor: pointer;
		transition:
			border-color 120ms ease,
			background 120ms ease,
			color 120ms ease;
	}
	.preset-tile:hover:not(:disabled),
	.preset-tile:focus-visible {
		border-color: var(--video-editor-focus-border);
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.preset-tile:disabled {
		cursor: not-allowed;
		opacity: 0.42;
	}
	.thumbnail {
		position: relative;
		display: grid;
		width: 2.25rem;
		height: 1.65rem;
		place-items: center;
		overflow: hidden;
		border-radius: 0.28rem;
		background: var(--video-editor-graph-bg);
	}
	.motion-origin {
		position: absolute;
		width: 0.25rem;
		height: 0.25rem;
		border: 1px solid var(--video-editor-muted);
		border-radius: 50%;
		opacity: 0.55;
	}
	.motion-glyph {
		position: relative;
		z-index: 1;
		width: 0.8rem;
		height: 0.8rem;
		border-radius: 0.18rem;
		background: var(--video-editor-accent);
		box-shadow: 0 0 0 1px var(--video-editor-accent-soft);
	}
	.preset-tile[data-kind='fade']:hover .motion-glyph,
	.preset-tile[data-kind='fade']:focus-visible .motion-glyph {
		animation: ve-motion-fade 700ms ease-in-out infinite alternate;
	}
	.preset-tile[data-kind='slide'][data-angle='0']:hover .motion-glyph,
	.preset-tile[data-kind='slide'][data-angle='0']:focus-visible .motion-glyph {
		animation: ve-motion-slide-right 700ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.preset-tile[data-kind='slide'][data-angle='180']:hover .motion-glyph,
	.preset-tile[data-kind='slide'][data-angle='180']:focus-visible .motion-glyph {
		animation: ve-motion-slide-left 700ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.preset-tile[data-kind='slide'][data-angle='90']:hover .motion-glyph,
	.preset-tile[data-kind='slide'][data-angle='90']:focus-visible .motion-glyph {
		animation: ve-motion-slide-down 700ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.preset-tile[data-kind='slide'][data-angle='270']:hover .motion-glyph,
	.preset-tile[data-kind='slide'][data-angle='270']:focus-visible .motion-glyph {
		animation: ve-motion-slide-up 700ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.preset-tile[data-kind='scale']:hover .motion-glyph,
	.preset-tile[data-kind='scale']:focus-visible .motion-glyph,
	.preset-tile[data-kind='pulse']:hover .motion-glyph,
	.preset-tile[data-kind='pulse']:focus-visible .motion-glyph {
		animation: ve-motion-scale 650ms cubic-bezier(0.34, 1.56, 0.64, 1) infinite alternate;
	}
	.preset-tile[data-kind='spin']:hover .motion-glyph,
	.preset-tile[data-kind='spin']:focus-visible .motion-glyph {
		animation: ve-motion-spin 750ms cubic-bezier(0.16, 1, 0.3, 1) infinite;
	}
	.preset-tile[data-kind='bounce']:hover .motion-glyph,
	.preset-tile[data-kind='bounce']:focus-visible .motion-glyph {
		animation: ve-motion-bounce 650ms cubic-bezier(0.2, 1.5, 0.4, 1) infinite;
	}
	.preset-tile[data-kind='shake']:hover .motion-glyph,
	.preset-tile[data-kind='shake']:focus-visible .motion-glyph {
		animation: ve-motion-shake 430ms ease-in-out infinite;
	}
	.preset-tile[data-kind='wobble']:hover .motion-glyph,
	.preset-tile[data-kind='wobble']:focus-visible .motion-glyph {
		animation: ve-motion-wobble 620ms ease-in-out infinite;
	}
	.preset-tile-wrap {
		display: grid;
		gap: 0.25rem;
	}
	.layer-add-btn {
		min-height: 1.5rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.32rem;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
		font-size: 0.5rem;
		font-weight: 700;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		cursor: pointer;
	}
	.layer-add-btn:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.layer-add-btn:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.layer-add-btn:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	@media (max-width: 640px) {
		.layer-add-btn,
		.applied-row,
		.applied-row > label,
		.applied-row button,
		.motion-clip-card button,
		.compatibility-filter {
			min-height: 2.75rem;
		}
	}
	@media (max-width: 360px) {
		.preset-grid {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.motion-status {
		min-height: 0.9rem;
		color: var(--video-editor-muted);
	}
	.motion-no-results {
		margin-top: 0.75rem;
		border: 1px dashed var(--video-editor-border);
		border-radius: 0.4rem;
		padding: 0.65rem;
		text-align: center;
		font-size: 0.6rem;
		color: var(--video-editor-muted);
	}
	@keyframes ve-motion-fade {
		from {
			opacity: 0.18;
		}
		to {
			opacity: 1;
		}
	}
	@keyframes ve-motion-slide-right {
		from {
			transform: translateX(-0.75rem);
			opacity: 0;
		}
		to {
			transform: translateX(0);
			opacity: 1;
		}
	}
	@keyframes ve-motion-slide-left {
		from {
			transform: translateX(0.75rem);
			opacity: 0;
		}
		to {
			transform: translateX(0);
			opacity: 1;
		}
	}
	@keyframes ve-motion-slide-down {
		from {
			transform: translateY(-0.5rem);
			opacity: 0;
		}
		to {
			transform: translateY(0);
			opacity: 1;
		}
	}
	@keyframes ve-motion-slide-up {
		from {
			transform: translateY(0.5rem);
			opacity: 0;
		}
		to {
			transform: translateY(0);
			opacity: 1;
		}
	}
	@keyframes ve-motion-scale {
		from {
			transform: scale(0.62);
			opacity: 0.45;
		}
		to {
			transform: scale(1.12);
			opacity: 1;
		}
	}
	@keyframes ve-motion-spin {
		from {
			transform: rotate(-180deg) scale(0.7);
			opacity: 0;
		}
		to {
			transform: rotate(0) scale(1);
			opacity: 1;
		}
	}
	@keyframes ve-motion-bounce {
		0% {
			transform: translateY(-0.5rem);
			opacity: 0;
		}
		72% {
			transform: translateY(0.12rem);
			opacity: 1;
		}
		100% {
			transform: translateY(0);
			opacity: 1;
		}
	}
	@keyframes ve-motion-shake {
		0%,
		100% {
			transform: translateX(0);
		}
		25% {
			transform: translateX(0.3rem);
		}
		75% {
			transform: translateX(-0.3rem);
		}
	}
	@keyframes ve-motion-wobble {
		0%,
		100% {
			transform: rotate(0);
		}
		30% {
			transform: rotate(10deg);
		}
		65% {
			transform: rotate(-8deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.preset-tile,
		.motion-glyph {
			animation: none !important;
			transition: none !important;
		}
	}
</style>
