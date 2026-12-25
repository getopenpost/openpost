<script lang="ts">
	/**
	 * Color page dock: the clip navigator, one header (target, palette tabs,
	 * Copy grade, Paste grade, Looks, Keyframes) and a body with the active
	 * palette's controls on the left and, when toggled, the shared keyframe
	 * editor on the right.
	 */
	import '#lib/components/editor-density/editor-density.css';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { resolveEditableColorTargetIds } from '#lib/video-editor/effects/color-targets.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { snapshotColorGrade } from '#lib/video-editor/effects/color-grade.ts';
	import {
		copyColorGradeFromItem,
		pasteColorGradeToItems
	} from '#lib/video-editor/effects/color-grade-clipboard.ts';
	import { getAnimatablePropertiesForItem } from '#lib/video-editor/timeline/animated-properties.ts';
	import { isEffectKeyframeProperty } from '#lib/video-editor/effects/effect-keyframes.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import { isColorTimelineItem } from '#lib/video-editor/timeline/color-mini-timeline.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import ColorClipNavigator from './color-clip-navigator.svelte';
	import ColorCurvesPanel from './color-curves-panel.svelte';
	import ColorLooks from './color-looks.svelte';
	import ColorMatchPopover from './color-match-popover.svelte';
	import ColorPaletteTabs, { type ColorPaletteOption } from './color-palette-tabs.svelte';
	import ColorWorkspace from './color-workspace.svelte';
	import EffectsPanel from './effects-panel.svelte';
	import KeyframeEditor from './keyframe-editor/keyframe-editor.svelte';
	import { colorGradeKeyframeRows } from './keyframe-editor/keyframe-rows';
	import { editorSettings, type ColorPalette } from '../settings/editor-settings.svelte';

	let {
		itemId,
		itemIds = [],
		onedit,
		onselectitems = () => undefined,
		oncreatesequencegrade,
		onscopechange = () => undefined,
		colorScope = 'clip',
		sequenceName
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
		onselectitems?: (itemIds: string[], primaryId: string) => void;
		oncreatesequencegrade?: () => string | null;
		onscopechange?: (scope: 'clip' | 'sequence') => void;
		colorScope?: 'clip' | 'sequence';
		sequenceName: string;
	} = $props();

	let status = $state('');
	let keyframeWidth = $state(editorSettings.value.colorKeyframeColumnWidth);
	let bodyWidth = $state(0);
	const keyframesVisible = $derived(editorSettings.value.colorKeyframesVisible);
	// The keyframe column never squeezes the controls below 560px.
	const effectiveKeyframeWidth = $derived(
		Math.max(320, Math.min(keyframeWidth, Math.max(320, bodyWidth - 560)))
	);
	const controlsWidth = $derived(bodyWidth - (keyframesVisible ? effectiveKeyframeWidth : 0));
	/** Wide docks show the curves beside the wheels, as Resolve does, instead of empty space. */
	const curvesBesideWheels = $derived(controlsWidth >= 1100);
	// With the curves beside the wheels, the Curves tab would only repeat them.
	const activePalette = $derived(
		curvesBesideWheels && editorSettings.value.colorPalette === 'curves'
			? 'primaries'
			: editorSettings.value.colorPalette
	);
	const colorTarget = $derived.by(() => {
		const sequenceGradeItemId =
			timelineStore.items.find((item) => item.type === 'adjustment' && item.sequenceColorGrade)
				?.id ?? null;
		const clipItemIds = itemIds.length > 0 ? itemIds : itemId ? [itemId] : [];
		const targetIds =
			colorScope === 'sequence' ? (sequenceGradeItemId ? [sequenceGradeItemId] : []) : clipItemIds;
		return {
			sequenceGradeItemId,
			itemIds: targetIds,
			itemId: itemId && targetIds.includes(itemId) ? itemId : (targetIds[0] ?? null)
		};
	});
	const targetItem = $derived(
		colorTarget.itemId ? timelineStore.itemById.get(colorTarget.itemId) : undefined
	);
	const editableTargetIds = $derived(
		resolveEditableColorTargetIds(
			colorTarget.itemId,
			colorTarget.itemIds,
			timelineStore.itemById,
			timelineStore.tracks
		)
	);
	const targetLabel = $derived.by(() => {
		if (colorScope === 'sequence') return sequenceName;
		if (colorTarget.itemIds.length > 1)
			return m.video_editor_items_selected({ count: colorTarget.itemIds.length });
		return targetItem?.label || m.video_editor_select_clip();
	});
	/** Every shot cut from the file of the selected clip, so one camera is graded as one. */
	const sameSourceIds = $derived.by(() => {
		if (colorScope !== 'clip' || colorTarget.itemIds.length !== 1 || !targetItem?.mediaId)
			return [];
		return timelineStore.items
			.filter((item) => item.type === targetItem.type && item.mediaId === targetItem.mediaId)
			.map((item) => item.id);
	});
	const eligibilityLabel = $derived(
		colorTarget.itemIds.length > editableTargetIds.length
			? m.video_editor_color_editable_targets({
					editable: editableTargetIds.length,
					total: colorTarget.itemIds.length
				})
			: null
	);
	const palettes = $derived<readonly ColorPaletteOption<ColorPalette>[]>([
		{ id: 'primaries', label: m.video_editor_color_primaries() },
		...(curvesBesideWheels
			? []
			: [{ id: 'curves' as const, label: m.video_editor_color_tab_curves() }]),
		{ id: 'qualifier', label: m.video_editor_color_tab_qualifier() },
		{ id: 'windows', label: m.video_editor_color_tab_window() },
		{ id: 'lut', label: m.video_editor_color_tab_lut() },
		{ id: 'effects', label: m.common_effects() }
	]);
	const dedicatedEffectId = $derived.by((): string | undefined => {
		if (activePalette === 'qualifier') return 'gpu-secondary-qualifier';
		if (activePalette === 'windows') return 'gpu-power-window';
		if (activePalette === 'lut') return 'gpu-lut';
		return undefined;
	});
	const visibleEffectIds = $derived(
		dedicatedEffectId === undefined ? undefined : [dedicatedEffectId]
	);
	const targetOptions = $derived([
		{ value: 'clip' as const, label: m.video_editor_clip() },
		{ value: 'sequence' as const, label: m.video_editor_color_whole_video() }
	]);
	const hasGrade = $derived(snapshotColorGrade(targetItem?.effects).length > 0);
	const keyframeRows = $derived(
		targetItem
			? colorGradeKeyframeRows(
					targetItem,
					getAnimatablePropertiesForItem(targetItem).filter(isEffectKeyframeProperty)
				)
			: []
	);
	const firstClip = $derived(
		timelineStore.items.filter(isColorTimelineItem).toSorted((a, b) => a.from - b.from)[0]
	);

	function gradeFirstClip(): void {
		if (!firstClip) return;
		setCurrentFrame(firstClip.from);
		onselectitems([firstClip.id], firstClip.id);
	}

	function copyGrade(): void {
		if (!colorTarget.itemId) return;
		const result = copyColorGradeFromItem(colorTarget.itemId);
		if (result) status = m.video_editor_color_grade_copied();
	}

	function pasteGrade(): void {
		const result = pasteColorGradeToItems(editableTargetIds);
		if (!result) return;
		status = m.video_editor_color_grade_pasted();
		onedit();
	}

	function startWholeVideoGrade(): void {
		const created = oncreatesequencegrade?.();
		if (created) onedit();
	}
</script>

<section
	class="dock editor-density"
	aria-label={m.video_editor_color_dock()}
	data-sequence-grade-item-id={colorTarget.sequenceGradeItemId ?? undefined}
>
	<ColorClipNavigator selectedItemIds={colorTarget.itemIds} {onselectitems} />
	<header class="dock-header">
		<SegmentedControl
			label={m.video_editor_color_target()}
			value={colorScope}
			options={targetOptions}
			fill={false}
			onchange={onscopechange}
		/>
		<span class="target-label" title={targetLabel} data-color-target-label>{targetLabel}</span>
		{#if sameSourceIds.length > 1}
			<button
				type="button"
				class="dock-action"
				onclick={() => onselectitems(sameSourceIds, colorTarget.itemId!)}
				data-color-select-source
			>
				{m.video_editor_color_all_shots({ name: targetItem?.label ?? '' })}
			</button>
		{/if}
		{#if eligibilityLabel}
			<span class="target-eligibility" data-color-target-eligibility>{eligibilityLabel}</span>
		{/if}
		<span class="divider" aria-hidden="true"></span>
		<ColorPaletteTabs
			{palettes}
			active={activePalette}
			label={m.video_editor_color_workspace()}
			onselect={(palette) => editorSettings.set('colorPalette', palette)}
		/>
		<span class="spacer"></span>
		{#if status}
			<span class="status" aria-live="polite">{status}</span>
		{/if}
		<button
			type="button"
			class="dock-action"
			disabled={!hasGrade}
			onclick={copyGrade}
			data-color-copy-grade
		>
			<ThemeIcon role="copy" class="size-3.5" />
			{m.video_editor_color_copy_grade()}
		</button>
		<button
			type="button"
			class="dock-action"
			disabled={!colorPreviewStore.gradeClipboard?.length || editableTargetIds.length === 0}
			onclick={pasteGrade}
			data-color-paste-grade
		>
			{m.video_editor_color_paste_grade()}
		</button>
		{#if colorScope === 'clip'}
			<ColorMatchPopover
				targetItemIds={editableTargetIds}
				{onedit}
				onstatus={(message) => (status = message)}
			/>
		{/if}
		<ColorLooks
			itemId={colorTarget.itemId}
			targetItemIds={editableTargetIds}
			{onedit}
			onstatus={(message) => (status = message)}
		/>
		<button
			type="button"
			class="dock-action"
			data-pressed={keyframesVisible}
			aria-pressed={keyframesVisible}
			onclick={() => editorSettings.set('colorKeyframesVisible', !keyframesVisible)}
			data-color-keyframes-toggle
		>
			<ProtectedIcon icon="editor-keyframe" class="size-3.5" />
			{m.video_editor_keyframes()}
		</button>
	</header>
	{#if colorScope === 'sequence' && !colorTarget.sequenceGradeItemId}
		<div class="empty">
			<p class="empty-title">{m.video_editor_color_whole_video_title()}</p>
			<button type="button" class="dock-action" onclick={startWholeVideoGrade}>
				{m.video_editor_color_whole_video_start()}
			</button>
		</div>
	{:else if colorScope === 'clip' && !targetItem}
		<div class="empty" data-color-empty>
			{#if firstClip}
				<p class="empty-title">{m.video_editor_color_empty_title()}</p>
				<button type="button" class="dock-action" onclick={gradeFirstClip}>
					{m.video_editor_color_empty_action()}
				</button>
			{:else}
				<p class="empty-title">{m.video_editor_color_empty_no_clips()}</p>
				<button
					type="button"
					class="dock-action"
					onclick={() => void editorCommands.invoke('workspace.edit')}
				>
					{m.video_editor_back_to_edit()}
				</button>
			{/if}
		</div>
	{:else}
		<div class="dock-body" bind:clientWidth={bodyWidth}>
			{#key `${colorScope}:${colorTarget.itemId ?? ''}`}
				<div
					class="controls"
					role="tabpanel"
					aria-label={palettes.find((palette) => palette.id === activePalette)?.label}
					data-color-active-palette={activePalette}
				>
					{#if activePalette === 'primaries' && curvesBesideWheels}
						<div class="primaries-split">
							<div class="wheels">
								<ColorWorkspace
									itemId={colorTarget.itemId}
									itemIds={colorTarget.itemIds}
									{onedit}
								/>
							</div>
							<div class="curves">
								<ColorCurvesPanel
									itemId={colorTarget.itemId}
									itemIds={colorTarget.itemIds}
									{onedit}
								/>
							</div>
						</div>
					{:else if activePalette === 'primaries'}
						<ColorWorkspace itemId={colorTarget.itemId} itemIds={colorTarget.itemIds} {onedit} />
					{:else if activePalette === 'curves'}
						<ColorCurvesPanel itemId={colorTarget.itemId} itemIds={colorTarget.itemIds} {onedit} />
					{:else}
						{#key activePalette}
							<EffectsPanel
								itemId={colorTarget.itemId}
								itemIds={colorTarget.itemIds}
								{onedit}
								hiddenGpuEffectIds={['gpu-color-wheels', 'gpu-curves']}
								visibleGpuEffectIds={visibleEffectIds}
								dedicatedGpuEffectId={dedicatedEffectId}
							/>
						{/key}
					{/if}
				</div>
			{/key}
			{#if keyframesVisible}
				<div
					class="keyframe-column"
					style:width="{effectiveKeyframeWidth}px"
					data-color-keyframe-column
				>
					<PanelResizeHandle
						edge="left"
						value={effectiveKeyframeWidth}
						minimum={320}
						maximum={Math.max(320, bodyWidth - 560)}
						defaultValue={460}
						label={m.video_editor_keyframe_editor()}
						onresize={(value) => (keyframeWidth = value)}
						oncommit={(value) => editorSettings.set('colorKeyframeColumnWidth', value)}
					/>
					{#if targetItem}
						<KeyframeEditor
							host="color"
							item={targetItem}
							rows={keyframeRows}
							propertyColumnWidth={212}
							onscrub={(frame) => setCurrentFrame(frame)}
							{onedit}
						/>
					{:else}
						<p class="empty-body p-4">{m.video_editor_select_clip()}</p>
					{/if}
				</div>
			{/if}
		</div>
	{/if}
</section>

<style>
	.dock {
		display: flex;
		height: 100%;
		min-height: 0;
		flex-direction: column;
		overflow: hidden;
		border-top: 1px solid var(--video-editor-border);
		background: var(--video-editor-panel);
		color: var(--video-editor-text);
	}
	.dock-header {
		display: flex;
		height: 2.25rem;
		flex-shrink: 0;
		align-items: center;
		gap: 0.375rem;
		overflow-x: auto;
		border-bottom: 1px solid var(--video-editor-border);
		padding-inline: 0.5rem;
		scrollbar-width: none;
	}
	.target-label {
		max-width: 12rem;
		min-width: 0;
		overflow: hidden;
		padding-inline: 0.25rem;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		font-weight: 600;
		color: var(--video-editor-text);
	}
	.target-eligibility,
	.status {
		flex-shrink: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.divider {
		width: 1px;
		height: 1.125rem;
		margin-inline: 0.25rem;
		flex-shrink: 0;
		background: color-mix(in oklch, var(--video-editor-border) 75%, var(--video-editor-muted));
	}
	.spacer {
		flex: 1;
	}
	:global(.dock-action) {
		display: inline-flex;
		height: 1.75rem;
		flex-shrink: 0;
		align-items: center;
		gap: 0.25rem;
		border-radius: 0.25rem;
		border: 1px solid var(--video-editor-border);
		padding-inline: 0.5rem;
		font-size: 12px;
		color: var(--video-editor-text);
		white-space: nowrap;
	}
	:global(.dock-action:hover:not(:disabled)) {
		background: var(--video-editor-control-hover);
	}
	:global(.dock-action:disabled) {
		opacity: 0.4;
	}
	:global(.dock-action:focus-visible) {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	:global(.dock-action[data-pressed='true']) {
		border-color: transparent;
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.dock-body {
		display: flex;
		min-height: 0;
		flex: 1;
	}
	.controls {
		min-width: 0;
		min-height: 0;
		flex: 1;
		overflow: hidden;
	}
	/* Sliders read best at a hand's width; a 1920px dock would stretch them to 1200px. */
	.controls:not([data-color-active-palette='primaries']) > :global(*) {
		max-width: 40rem;
	}
	.primaries-split {
		display: flex;
		height: 100%;
		min-height: 0;
	}
	.primaries-split .wheels {
		min-width: 0;
		flex: 1;
	}
	.primaries-split .curves {
		width: 22rem;
		flex-shrink: 0;
		border-inline-start: 1px solid var(--video-editor-border);
	}
	.keyframe-column {
		position: relative;
		display: flex;
		min-height: 0;
		flex-shrink: 0;
		flex-direction: column;
		border-inline-start: 1px solid var(--video-editor-border);
	}
	.empty {
		display: flex;
		min-height: 0;
		flex: 1;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 0.5rem;
		padding: 1rem;
		text-align: center;
	}
	.empty-title {
		font-size: 13px;
		font-weight: 600;
	}
	.empty-body {
		max-width: 28rem;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	@media (pointer: coarse) {
		:global(.dock-action) {
			min-height: 2.75rem;
		}
	}
</style>
