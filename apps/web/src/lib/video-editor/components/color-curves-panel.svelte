<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import type { GpuEffect } from '#lib/video-editor/effects/types.ts';
	import type { GpuParamValues } from '#lib/video-editor/effects/gpu/types.ts';
	import { getGpuEffectDefaultParams } from '#lib/video-editor/effects/gpu/registry.ts';
	import { resolveAnimatedEffectsAt } from '#lib/video-editor/effects/effect-keyframes.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { setAnimatedGpuEffectParamsOnItems } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { resolveEditableColorTargetIds } from '#lib/video-editor/effects/color-targets.ts';
	import ColorEffectHeader from './color-effect-header.svelte';
	import GpuCurvesEditor from '#lib/components/editor-color-curves.svelte';

	const EFFECT_ID = 'gpu-curves';
	const SYNTHETIC_EFFECT_ID = '__color-curves__';

	let {
		itemId,
		itemIds = [],
		onedit
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
	} = $props();
	let draftSourceItemId: string | null = null;
	let draftTargetItemIds: string[] = [];

	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const storedEffect = $derived(
		item?.effects?.find(
			(effect): effect is GpuEffect => effect.type === 'gpu' && effect.effectId === EFFECT_ID
		)
	);
	const displayEffect = $derived<GpuEffect>(
		(item ? resolveAnimatedEffectsAt(item, timelineStore.currentFrame) : undefined)?.find(
			(effect): effect is GpuEffect => effect.type === 'gpu' && effect.effectId === EFFECT_ID
		) ?? {
			id: SYNTHETIC_EFFECT_ID,
			type: 'gpu',
			effectId: EFFECT_ID,
			enabled: true,
			params: getGpuEffectDefaultParams(EFFECT_ID)
		}
	);
	const targetItemIds = $derived(
		resolveEditableColorTargetIds(itemId, itemIds, timelineStore.itemById, timelineStore.tracks)
	);

	function clearDraft(): void {
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
		else if (itemId) colorPreviewStore.clearEffectDraft(itemId, storedEffect?.id);
		draftSourceItemId = null;
		draftTargetItemIds = [];
	}

	function draft(params: GpuParamValues | null): void {
		if (!params) {
			clearDraft();
			return;
		}
		if (!itemId || targetItemIds.length === 0) return;
		if (!draftSourceItemId) {
			draftSourceItemId = itemId;
			draftTargetItemIds = [...targetItemIds];
		}
		const previewTargetItemId = draftTargetItemIds[0];
		if (!previewTargetItemId) return;
		const effectIds = draftTargetItemIds.flatMap((id) => {
			const effect = timelineStore.itemById
				.get(id)
				?.effects?.find(
					(candidate) => candidate.type === 'gpu' && candidate.effectId === EFFECT_ID
				);
			return effect?.type === 'gpu' ? [effect.id] : [];
		});
		colorPreviewStore.setEffectDraft(
			previewTargetItemId,
			displayEffect,
			params,
			effectIds,
			draftTargetItemIds
		);
	}

	function commit(params: GpuParamValues): void {
		if (!itemId) return;
		const commitTargetItemIds = draftSourceItemId ? draftTargetItemIds : targetItemIds;
		clearDraft();
		if (
			setAnimatedGpuEffectParamsOnItems(
				commitTargetItemIds,
				EFFECT_ID,
				timelineStore.currentFrame,
				params,
				() => autoKeyframeStore.recording
			)
		)
			onedit();
	}
</script>

<section
	class="flex h-full min-h-0 flex-col"
	aria-label={m['video_editor_gpu_effect_gpu-curves']()}
>
	<ColorEffectHeader
		{itemId}
		{itemIds}
		effectId={EFFECT_ID}
		label={m['video_editor_gpu_effect_gpu-curves']()}
		{onedit}
	/>
	<div class="min-h-0 flex-1 overflow-hidden p-2">
		<GpuCurvesEditor
			compact
			gpuEffect={{ ...displayEffect, enabled: displayEffect.enabled && targetItemIds.length > 0 }}
			ondraft={draft}
			oncommit={commit}
		/>
	</div>
</section>
