<script lang="ts">
	/**
	 * Color page Primaries: the wheels and balance fields, plus the auto
	 * balance and eyedropper picks that read the current preview frame.
	 */
	import { onDestroy } from 'svelte';
	import { StatusLine } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		autoExposureAndWhiteBalanceFromFrame,
		blackPointFromPick,
		luma601,
		whiteBalanceFromPick,
		whitePointFromPick
	} from '#lib/video-editor/effects/color-grade.ts';
	import {
		colorPreviewStore,
		type ColorPickerKind
	} from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { scopeSamples } from '#lib/video-editor/effects/scope-samples.svelte.ts';
	import { setAnimatedGpuEffectParamsOnItems } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { isColorGradeTargetEditable } from '#lib/video-editor/effects/color-targets.ts';
	import { resolveAnimatedEffectsAt } from '#lib/video-editor/effects/effect-keyframes.ts';
	import { getGpuEffectDefaultParams } from '#lib/video-editor/effects/gpu/registry.ts';
	import ColorPrimaryControls from './color-primary-controls.svelte';

	let {
		itemId,
		itemIds = [],
		onedit
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
	} = $props();
	let status = $state('');

	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const isVisual = $derived(item?.type !== 'audio' && item !== undefined);
	const selectedVisualItemIds = $derived.by(() => {
		const requested = itemId && itemIds.includes(itemId) ? itemIds : itemId ? [itemId] : [];
		return Array.from(new Set(requested)).filter(
			(id) => timelineStore.itemById.get(id)?.type !== 'audio'
		);
	});
	const editableTargetItemIds = $derived.by(() =>
		selectedVisualItemIds.filter((id) => {
			const candidate = timelineStore.itemById.get(id);
			return candidate !== undefined && isColorGradeTargetEditable(candidate, timelineStore.tracks);
		})
	);
	onDestroy(() => {
		if (colorPreviewStore.activePicker?.itemId === itemId) colorPreviewStore.cancelPick();
		if (colorPreviewStore.frameCaptureItemId === itemId) colorPreviewStore.cancelFrameCapture();
	});

	$effect(() => {
		const picker = colorPreviewStore.activePicker;
		if (picker && picker.itemId !== itemId) colorPreviewStore.cancelPick();
		const captureItemId = colorPreviewStore.frameCaptureItemId;
		if (captureItemId && captureItemId !== itemId) colorPreviewStore.cancelFrameCapture();
	});

	function readWheelParam(name: string): number {
		const defaults = getGpuEffectDefaultParams('gpu-color-wheels');
		const effect = (
			item ? resolveAnimatedEffectsAt(item, timelineStore.currentFrame) : undefined
		)?.find((entry) => entry.type === 'gpu' && entry.effectId === 'gpu-color-wheels');
		if (!effect || effect.type !== 'gpu') return Number(defaults[name] ?? 0);
		return Number(effect.params[name] ?? defaults[name] ?? 0);
	}

	function applyWheelParams(
		updates: Record<string, number>,
		message: string,
		targets: readonly string[] = editableTargetItemIds
	): void {
		if (!itemId) return;
		status = message;
		if (
			setAnimatedGpuEffectParamsOnItems(
				targets,
				'gpu-color-wheels',
				timelineStore.currentFrame,
				updates,
				() => autoKeyframeStore.recording
			)
		)
			onedit();
	}

	async function autoBalance(): Promise<void> {
		if (!itemId) return;
		const targetItemId = itemId;
		const targetItemIdsAtStart = [...editableTargetItemIds];
		if (targetItemIdsAtStart.length === 0) return;
		status = m.video_editor_color_analyzing();
		// Prefer the shared `color.auto` command (linear working space across source frames).
		if (editorCommands.get('color.auto')) {
			const result = await editorCommands.invoke('color.auto', {
				itemIds: targetItemIdsAtStart
			});
			if (itemId !== targetItemId) return;
			if (result.ok) {
				status = m.video_editor_color_auto_applied();
				onedit();
				return;
			}
		}
		// Fallback for live-captured items without decodable media: use the same linear solver on the preview frame.
		const captured = await colorPreviewStore.requestFrameCapture(targetItemId);
		const fallback = scopeSamples.current;
		const image =
			captured ?? (fallback?.itemId === targetItemId ? scopeSamples.readImage(fallback) : null);
		if (!image || itemId !== targetItemId) {
			status = m.video_editor_color_sample_unavailable();
			return;
		}
		const updates = autoExposureAndWhiteBalanceFromFrame(image);
		applyWheelParams({ ...updates }, m.video_editor_color_auto_applied(), targetItemIdsAtStart);
	}

	async function pick(kind: ColorPickerKind): Promise<void> {
		if (!itemId) return;
		const targetItemId = itemId;
		const targetItemIdsAtStart = [...editableTargetItemIds];
		if (targetItemIdsAtStart.length === 0) return;
		status = m.video_editor_color_picker_instruction();
		const picked = await colorPreviewStore.requestPick(targetItemId, kind);
		if (!picked || itemId !== targetItemId) {
			status = '';
			return;
		}
		if (kind === 'white-balance') {
			const correction = whiteBalanceFromPick(
				picked,
				readWheelParam('temperature'),
				readWheelParam('tint')
			);
			applyWheelParams(
				{ ...correction },
				m.video_editor_color_white_balance_applied(),
				targetItemIdsAtStart
			);
			return;
		}
		const pickedLuma = luma601(picked);
		if (kind === 'black-point') {
			applyWheelParams(
				{ lift: blackPointFromPick(pickedLuma, readWheelParam('lift')) },
				m.video_editor_color_black_point_applied(),
				targetItemIdsAtStart
			);
			return;
		}
		applyWheelParams(
			{ gain: whitePointFromPick(pickedLuma, readWheelParam('gain')) },
			m.video_editor_color_white_point_applied(),
			targetItemIdsAtStart
		);
	}
</script>

{#if isVisual}
	<section
		class="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--video-editor-panel)]"
		aria-label={m.video_editor_color_workspace()}
	>
		<div class="min-h-0 flex-1">
			<ColorPrimaryControls
				{itemId}
				{itemIds}
				{onedit}
				onautobalance={() => void autoBalance()}
				onpick={(kind) => void pick(kind)}
				compact
			/>
		</div>
		{#if status}
			<StatusLine
				segments={[status]}
				live
				class="shrink-0 border-t border-[var(--video-editor-border)] px-2 text-[var(--video-editor-muted)]"
			/>
		{/if}
	</section>
{/if}
