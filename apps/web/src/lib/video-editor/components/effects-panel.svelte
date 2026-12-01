<!--
	Effects panel: per-clip effect stack of GPU effects (WebGL2 pipeline).
	Sliders draft locally and commit one undoable update on release.
-->
<script lang="ts">
	import { isAbortError } from '#lib/errors.ts';
	import { mergeProps } from 'bits-ui';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { onDestroy, onMount } from 'svelte';
	import * as ContextMenu from '#lib/components/ui/context-menu/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { SliderRow } from '#lib/components/editor-density/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import { ThemeIcon, ProtectedIcon } from '#lib/themes/icons/index.ts';
	import type { GpuEffect, ItemEffect } from '#lib/video-editor/effects/types.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import {
		addEffectTemplates,
		getCompatibleGpuEffectIds,
		isEffectAtDefaults,
		moveEffectOnItems,
		removeEffectOnItems,
		resetEffectOnItems,
		setEffectEnabledOnItems,
		setAllEffectsEnabledOnItems,
		setGpuEffectParam,
		setGpuEffectData,
		setGpuEffectDataOnItems
	} from '#lib/video-editor/timeline/actions/effects.ts';
	import {
		getGpuEffect,
		getGpuEffectDefaultParams
	} from '#lib/video-editor/effects/gpu/registry.ts';
	import { effectCatalog } from '#lib/video-editor/effects/catalog.ts';
	import { gpuEffectLabel } from '#lib/video-editor/effects/gpu/i18n.ts';
	import ColorScopes from './color-scopes.svelte';
	import GpuCurvesEditor from '#lib/components/editor-color-curves.svelte';
	import GpuGradientMapPanel from './gpu-gradient-map-panel.svelte';
	import GpuParamControl from './gpu-param-control.svelte';
	import { executeAtomic } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import GpuPowerWindowPanel from './gpu-power-window-panel.svelte';
	import GpuQualifierPanel from './gpu-qualifier-panel.svelte';
	import EffectPicker, { type EffectPickerOption } from './effect-picker.svelte';
	import type { GpuParamValue } from '#lib/video-editor/effects/gpu/types.ts';
	import {
		clearEffectDragData,
		setEffectDragData,
		type EffectDragData,
		type EffectTemplate
	} from '#lib/video-editor/timeline/effect-drop.ts';
	import {
		effectTemplatesFromItems,
		loadEffectPresets,
		persistEffectPresets,
		removeEffectPreset,
		saveEffectPreset,
		type EffectPreset
	} from '#lib/video-editor/effects/effect-presets.ts';
	import {
		removeKeyframe,
		setAnimatedProperty,
		setKeyframe
	} from '#lib/video-editor/timeline/actions/keyframes.ts';
	import {
		effectKeyframeValue,
		getGpuEffectKeyframeProperty,
		resolveAnimatedEffectsAt
	} from '#lib/video-editor/effects/effect-keyframes.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { emitEditorSound } from '#lib/video-editor/sounds/editor-sounds.ts';
	import { getSpatialPointEffectConfig } from '#lib/video-editor/effects/spatial-point-editor.ts';
	import { spatialEffectEditorStore } from '#lib/video-editor/preview/spatial-effect-editor.svelte.ts';
	import { resolveEditableColorTargetIds } from '#lib/video-editor/effects/color-targets.ts';

	let {
		itemId,
		itemIds = [],
		onedit,
		showScopes = false,
		hiddenGpuEffectIds = [],
		visibleGpuEffectIds,
		dedicatedGpuEffectId,
		scrollWithParent = false
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
		showScopes?: boolean;
		hiddenGpuEffectIds?: readonly string[];
		visibleGpuEffectIds?: readonly string[];
		dedicatedGpuEffectId?: string;
		scrollWithParent?: boolean;
	} = $props();

	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const hiddenGpuEffects = $derived(new Set(hiddenGpuEffectIds));
	const visibleGpuEffects = $derived(
		visibleGpuEffectIds === undefined ? null : new Set(visibleGpuEffectIds)
	);
	function gpuEffectVisible(effectId: string): boolean {
		return !hiddenGpuEffects.has(effectId) && (visibleGpuEffects?.has(effectId) ?? true);
	}
	const effects = $derived(
		(item?.effects ?? []).filter((effect) => gpuEffectVisible(effect.effectId))
	);
	const allEffectsEnabled = $derived(
		effects.length > 0 && effects.every((effect) => effect.enabled)
	);
	const resolvedEffects = $derived(
		item ? (resolveAnimatedEffectsAt(item, timelineStore.currentFrame) ?? []) : []
	);
	const selectedEffectItemIds = $derived(
		resolveEditableColorTargetIds(itemId, itemIds, timelineStore.itemById, timelineStore.tracks)
	);
	const displayItemEditable = $derived(itemId !== null && selectedEffectItemIds.includes(itemId));
	const dedicatedGpuEffect = $derived(
		dedicatedGpuEffectId ? getGpuEffect(dedicatedGpuEffectId) : undefined
	);
	/**
	 * A dedicated Color tab (Qualifier, Window, LUT) shows its controls before
	 * the effect exists; the first edit creates it on the selected clips.
	 */
	const pendingDedicatedEffect = $derived.by((): GpuEffect | null => {
		if (!dedicatedGpuEffectId || !dedicatedGpuEffect || effects.length > 0 || !itemId) return null;
		return {
			id: PENDING_EFFECT_ID,
			type: 'gpu',
			effectId: dedicatedGpuEffectId,
			enabled: true,
			params: getGpuEffectDefaultParams(dedicatedGpuEffectId)
		};
	});
	const listedEffects = $derived<ItemEffect[]>(
		pendingDedicatedEffect ? [pendingDedicatedEffect] : effects
	);

	const panelId = $props.id();
	const PENDING_EFFECT_ID = 'pending-dedicated-effect';

	/** The real effect for an edit, creating a pending dedicated effect first. */
	function materialize(effect: GpuEffect): GpuEffect | null {
		if (effect.id !== PENDING_EFFECT_ID) return effect;
		if (!addEffectTemplates(selectedEffectItemIds, [{ kind: 'gpu', effectId: effect.effectId }]))
			return null;
		return (
			(itemId ? timelineStore.itemById.get(itemId) : undefined)?.effects?.find(
				(candidate): candidate is GpuEffect =>
					candidate.type === 'gpu' && candidate.effectId === effect.effectId
			) ?? null
		);
	}

	/** Runs an edit on the real effect; a pending one is created in the same undo step. */
	function withRealEffect(effect: GpuEffect, edit: (real: GpuEffect) => void): boolean {
		if (effect.id !== PENDING_EFFECT_ID) return false;
		executeAtomic('ADD_EFFECT', () => {
			const real = materialize(effect);
			if (real) edit(real);
			return real !== null;
		});
		return true;
	}

	let pendingKind = $state('gpu-brightness');
	let userPresets = $state<EffectPreset[]>([]);
	let presetName = $state('');
	let showPresetSave = $state(false);
	let collapsedEffects = $state<Set<string>>(new Set());
	let presetStatus = $state('');
	let lutStatus = $state('');
	let lutStatusEffectId = $state<string | null>(null);
	let curveDraftSourceItemId: string | null = null;
	let curveDraftTargetItemIds: string[] = [];
	let curveDraftPreviewItemId: string | null = null;
	let curveDraftEffectId: string | null = null;

	const catalog = $derived(effectCatalog());

	const effectOptions = $derived<EffectPickerOption[]>([
		...catalog.flatMap((group) =>
			group.items
				.filter((entry) => presetIsVisible(entry.effects))
				.map((entry) => ({
					value: entry.id,
					label: entry.label,
					group: group.label,
					gpuEffectId: entry.effectId,
					previewEffects: entry.effectId ? undefined : entry.effects,
					hint: effectHint(entry.id)
				}))
		),
		...userPresets
			.filter((preset) => presetIsVisible(preset.effects))
			.map((preset) => ({
				value: `user-preset:${preset.id}`,
				label: preset.name,
				group: m.video_editor_effects_my_presets(),
				previewEffects: preset.effects,
				removable: true
			}))
	]);

	$effect(() => {
		if (!effectOptions.some((option) => option.value === pendingKind)) {
			pendingKind = effectOptions[0]?.value ?? '';
		}
	});

	function effectHint(id: string): string | undefined {
		switch (id) {
			case 'preset:crt':
				return m.video_editor_effect_hint_crt();
			case 'preset:retro-tv':
				return m.video_editor_effect_hint_retro_tv();
			case 'preset:vintage':
				return m.video_editor_effect_hint_vintage();
			case 'preset:noir':
				return m.video_editor_effect_hint_noir();
			case 'preset:cold':
				return m.video_editor_effect_hint_cold();
			case 'preset:warm':
				return m.video_editor_effect_hint_warm();
			case 'preset:dramatic':
				return m.video_editor_effect_hint_dramatic();
			case 'preset:faded':
				return m.video_editor_effect_hint_faded();
			case 'gpu-lut':
				return m.video_editor_effect_hint_lut();
			case 'gpu-vignette':
				return m.video_editor_effect_hint_vignette();
			case 'gpu-grain':
				return m.video_editor_effect_hint_grain();
			case 'gpu-chroma-key':
				return m.video_editor_effect_hint_chroma_key();
			case 'gpu-curves':
				return m.video_editor_effect_hint_curves();
			case 'gpu-levels':
				return m.video_editor_effect_hint_levels();
			case 'gpu-posterize':
				return m.video_editor_effect_hint_posterize();
			case 'gpu-dither':
				return m.video_editor_effect_hint_dither();
			default:
				return undefined;
		}
	}

	function presetIsVisible(templates: readonly EffectTemplate[]): boolean {
		return templates.every((template) => gpuEffectVisible(template.effectId));
	}

	function addSelectedEffect(kind: string): void {
		pendingKind = kind;
		const templates = pendingEffectTemplates(kind);
		if (templates.length > 0 && addEffectTemplates(selectedEffectItemIds, templates)) onedit();
	}

	function pendingEffectTemplates(kind = pendingKind): EffectTemplate[] {
		if (kind.startsWith('user-preset:')) {
			return (userPresets.find((preset) => preset.id === kind.slice(12))?.effects ?? []).map(
				cloneTemplate
			);
		}
		const entry = catalog
			.flatMap((group) => group.items)
			.find((candidate) => candidate.id === kind);
		return entry && presetIsVisible(entry.effects) ? entry.effects.map(cloneTemplate) : [];
	}

	function pendingEffectLabel(): string {
		return effectOptions.find((option) => option.value === pendingKind)?.label ?? pendingKind;
	}

	function startEffectDrag(event: DragEvent): void {
		const templates = pendingEffectTemplates();
		if (templates.length === 0 || !event.dataTransfer) {
			event.preventDefault();
			return;
		}
		const payload: EffectDragData = {
			type: 'timeline-effect',
			label: pendingEffectLabel(),
			effects: templates
		};
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setData('application/json', JSON.stringify(payload));
		setEffectDragData(payload);
	}

	function cloneTemplate(template: EffectTemplate): EffectTemplate {
		return { ...template, params: template.params ? { ...template.params } : undefined };
	}

	function saveCurrentPreset(): void {
		const next = saveEffectPreset(userPresets, presetName, effectTemplatesFromItems(effects));
		const saved = next.find(
			(preset) => preset.name.toLocaleLowerCase() === presetName.trim().toLocaleLowerCase()
		);
		if (!saved) return;
		if (!persistEffectPresets(next)) {
			presetStatus = m.video_editor_effects_preset_save_failed();
			return;
		}
		userPresets = next;
		pendingKind = `user-preset:${saved.id}`;
		presetStatus = m.video_editor_effects_preset_saved({ name: saved.name });
		presetName = '';
		showPresetSave = false;
	}

	function deleteUserPreset(value: string): void {
		if (!value.startsWith('user-preset:')) return;
		const presetId = value.slice(12);
		const preset = userPresets.find((entry) => entry.id === presetId);
		if (!preset) return;
		const next = removeEffectPreset(userPresets, presetId);
		if (!persistEffectPresets(next)) {
			presetStatus = m.video_editor_effects_preset_delete_failed();
			return;
		}
		userPresets = next;
		if (pendingKind === value) pendingKind = 'gpu-brightness';
		presetStatus = m.video_editor_effects_preset_deleted({ name: preset.name });
	}

	onMount(() => {
		userPresets = loadEffectPresets();
	});

	function finishEffectDrag(): void {
		clearEffectDragData();
	}

	onDestroy(() => {
		clearEffectDragData();
		if (curveDraftPreviewItemId) colorPreviewStore.clearEffectDraft(curveDraftPreviewItemId);
		else if (itemId) colorPreviewStore.clearEffectDraft(itemId);
		if (spatialEffectEditorStore.editingItemId === itemId) stopSpatialEditing();
	});

	function resolvedGpuEffect(effect: GpuEffect): GpuEffect {
		const resolved = resolvedEffects.find((candidate) => candidate.id === effect.id);
		return resolved ?? effect;
	}

	function gpuRecovery(effect: GpuEffect): { message: string; params: string[] } | null {
		if (effect.effectId === 'gpu-pixel-sort' || effect.effectId === 'gpu-pixel-sort-hq') {
			const schema = getGpuEffect(effect.effectId)?.schema ?? [];
			const low = Number(
				effect.params.low ?? schema.find((param) => param.name === 'low')?.default
			);
			const high = Number(
				effect.params.high ?? schema.find((param) => param.name === 'high')?.default
			);
			return low > high
				? { message: m.video_editor_gpu_pixel_sort_empty_range(), params: ['low', 'high'] }
				: null;
		}
		if (
			effect.effectId === 'gpu-ascii' &&
			effect.params.charSet === 'custom' &&
			String(effect.params.customChars ?? '').trim().length === 0
		) {
			return { message: m.video_editor_gpu_ascii_empty_custom(), params: ['customChars'] };
		}
		return null;
	}

	function effectRelativeFrame(): number | null {
		if (
			!item ||
			timelineStore.currentFrame < item.from ||
			timelineStore.currentFrame >= item.from + item.durationInFrames
		) {
			return null;
		}
		return timelineStore.currentFrame - item.from;
	}

	function commitGpuParam(effect: GpuEffect, paramName: string, value: GpuParamValue): void {
		if (withRealEffect(effect, (real) => commitGpuParam(real, paramName, value))) return;
		clearCurveDraft();
		if (!itemId || !item) return;
		if (!displayItemEditable) {
			if (
				setGpuEffectDataOnItems(itemId, selectedEffectItemIds, effect.id, { [paramName]: value })
			) {
				onedit();
			}
			return;
		}
		const property = getGpuEffectKeyframeProperty(effect, paramName);
		const encoded = property ? effectKeyframeValue(effect, paramName, value) : null;
		const updated =
			property && encoded !== null && effectRelativeFrame() !== null
				? setAnimatedProperty(
						itemId,
						property,
						timelineStore.currentFrame,
						encoded,
						autoKeyframeStore.recording
					)
				: setGpuEffectParam(itemId, effect.id, paramName, value);
		if (updated) onedit();
	}

	function commitGpuParams(effect: GpuEffect, updates: Record<string, GpuParamValue>): void {
		if (withRealEffect(effect, (real) => commitGpuParams(real, updates))) return;
		if (!itemId || !item) return;
		if (!displayItemEditable) {
			clearCurveDraft();
			if (setGpuEffectDataOnItems(itemId, selectedEffectItemIds, effect.id, updates)) onedit();
			return;
		}
		const apply = (): boolean => {
			let changed = false;
			for (const [paramName, value] of Object.entries(updates)) {
				const property = getGpuEffectKeyframeProperty(effect, paramName);
				const encoded = property ? effectKeyframeValue(effect, paramName, value) : null;
				const updated =
					property && encoded !== null && effectRelativeFrame() !== null
						? setAnimatedProperty(
								itemId,
								property,
								timelineStore.currentFrame,
								encoded,
								autoKeyframeStore.recording
							)
						: setGpuEffectParam(itemId, effect.id, paramName, value);
				changed = updated || changed;
			}
			return changed;
		};
		if (executeAtomic('SET_GPU_EFFECT_PARAMS', apply)) onedit();
	}

	function draftCurveParams(effect: GpuEffect, params: Record<string, GpuParamValue> | null): void {
		if (!params) {
			clearCurveDraft();
			return;
		}
		if (!itemId || selectedEffectItemIds.length === 0) return;
		if (!curveDraftSourceItemId) {
			curveDraftSourceItemId = itemId;
			curveDraftTargetItemIds = [...selectedEffectItemIds];
			curveDraftPreviewItemId = curveDraftTargetItemIds[0] ?? null;
			curveDraftEffectId = effect.id;
		}
		if (!curveDraftPreviewItemId || !curveDraftSourceItemId) return;
		colorPreviewStore.setEffectDraft(
			curveDraftPreviewItemId,
			effect,
			params,
			getCompatibleGpuEffectIds(
				curveDraftSourceItemId,
				curveDraftTargetItemIds,
				curveDraftEffectId ?? effect.id
			),
			[curveDraftPreviewItemId]
		);
	}

	function commitCurveParams(effect: GpuEffect, params: Record<string, GpuParamValue>): void {
		if (withRealEffect(effect, (real) => commitCurveParams(real, params))) return;
		const sourceItemId = curveDraftSourceItemId ?? itemId;
		const targetItemIds = curveDraftSourceItemId ? curveDraftTargetItemIds : selectedEffectItemIds;
		const effectId = curveDraftEffectId ?? effect.id;
		clearCurveDraft();
		if (!sourceItemId) return;
		if (setGpuEffectDataOnItems(sourceItemId, targetItemIds, effectId, params)) onedit();
	}

	function clearCurveDraft(): void {
		if (curveDraftPreviewItemId) {
			colorPreviewStore.clearEffectDraft(curveDraftPreviewItemId, curveDraftEffectId ?? undefined);
		}
		curveDraftSourceItemId = null;
		curveDraftTargetItemIds = [];
		curveDraftPreviewItemId = null;
		curveDraftEffectId = null;
	}

	function toggleEffectKeyframe(effect: GpuEffect, paramName: string): void {
		if (withRealEffect(effect, (real) => toggleEffectKeyframe(real, paramName))) return;
		if (!itemId || !item) return;
		const property = getGpuEffectKeyframeProperty(effect, paramName);
		const relativeFrame = effectRelativeFrame();
		if (!property || relativeFrame === null) return;
		const track = item.keyframes?.[property];
		if (track?.frames.includes(relativeFrame)) {
			if (removeKeyframe(itemId, property, relativeFrame)) onedit();
			return;
		}
		const resolved = resolvedGpuEffect(effect);
		const encoded = effectKeyframeValue(
			effect,
			paramName,
			resolved.params[paramName] ?? effect.params[paramName] ?? 0
		);
		if (encoded !== null && setKeyframe(itemId, property, relativeFrame, encoded)) onedit();
	}

	function effectKeyframeControl(effect: GpuEffect, paramName: string) {
		if (!itemId || !item) return undefined;
		const property = getGpuEffectKeyframeProperty(effect, paramName);
		if (!property) return undefined;
		const relativeFrame = effectRelativeFrame();
		const track = item.keyframes?.[property];
		return {
			hasTrack: Boolean(track?.frames.length),
			atCurrentFrame: relativeFrame !== null && Boolean(track?.frames.includes(relativeFrame)),
			canKeyframe: displayItemEditable && relativeFrame !== null,
			onToggleKeyframe: () => toggleEffectKeyframe(effect, paramName)
		};
	}

	async function importLut(pending: GpuEffect): Promise<void> {
		if (!itemId) return;
		const effect = materialize(pending);
		if (!effect) return;
		lutStatusEffectId = effect.id;
		if (!window.showOpenFilePicker) {
			lutStatus = m.video_editor_effects_lut_picker_unsupported();
			return;
		}
		try {
			const handles = await window.showOpenFilePicker({
				types: [{ description: '3D LUT', accept: { 'text/plain': ['.cube'] } }],
				multiple: false
			});
			if (!handles[0]) return;
			const file = await handles[0].getFile();
			const { parseCubeLut, packCubeLutForStorage } =
				await import('#lib/video-editor/effects/gpu/lut.ts');
			const parsed = parseCubeLut(await file.text());
			// packCubeLutForStorage resamples to MAX_EMBEDDED_LUT_SIZE (33^3);
			// larger .cube files keep full fidelity only outside the project.
			const stored = packCubeLutForStorage(parsed);
			const name = parsed.title ?? file.name.replace(/\.cube$/i, '');
			if (
				!setGpuEffectData(itemId, effect.id, {
					lutName: name,
					lutSize: stored.size,
					lutData: stored.data
				})
			) {
				lutStatus = m.video_editor_effects_lut_import_failed();
				return;
			}
			lutStatus = m.video_editor_effects_lut_imported({ name });
			onedit();
		} catch (error) {
			if (isAbortError(error)) return;
			lutStatus = m.video_editor_effects_lut_import_failed();
		}
	}

	function resetLut(effect: GpuEffect): void {
		if (!itemId) return;
		// Mirror FreeCut's triple-param reset: clear the stored file payload so
		// the effect falls back to its identity (intensity-only) behavior.
		if (
			setGpuEffectData(itemId, effect.id, {
				lutName: '',
				lutSize: 0,
				lutData: ''
			})
		) {
			lutStatusEffectId = effect.id;
			lutStatus = m.video_editor_effects_lut_reset_done();
			onedit();
		}
	}

	function effectLabel(effect: ItemEffect): string {
		const definition = getGpuEffect(effect.effectId);
		return definition ? gpuEffectLabel(definition) : effect.effectId;
	}

	function moveStackEffect(effectId: string, direction: -1 | 1): void {
		if (!itemId) return;
		if (moveEffectOnItems(itemId, selectedEffectItemIds, effectId, direction, hiddenGpuEffectIds))
			onedit();
	}

	function toggleAllEffects(): void {
		if (setAllEffectsEnabledOnItems(selectedEffectItemIds, !allEffectsEnabled, hiddenGpuEffectIds))
			onedit();
	}

	function toggleEffectCollapsed(effectId: string): void {
		const next = new Set(collapsedEffects);
		if (next.has(effectId)) next.delete(effectId);
		else next.add(effectId);
		collapsedEffects = next;
	}

	function toggleStackEffect(effect: ItemEffect): void {
		if (!itemId) return;
		if (
			effect.enabled &&
			spatialEffectEditorStore.editingItemId === itemId &&
			spatialEffectEditorStore.editingEffectId === effect.id
		) {
			stopSpatialEditing();
		}
		if (
			setEffectEnabledOnItems(
				itemId,
				selectedEffectItemIds,
				effect.id,
				!effect.enabled,
				hiddenGpuEffectIds
			)
		) {
			onedit();
			emitEditorSound(effect.enabled ? 'toggleOff' : 'toggleOn', editorSession.clock.isPlaying);
		}
	}

	function resetStackEffect(effectId: string): void {
		if (!itemId) return;
		if (resetEffectOnItems(itemId, selectedEffectItemIds, effectId, hiddenGpuEffectIds)) onedit();
	}

	function removeStackEffect(effectId: string): void {
		if (!itemId) return;
		if (
			spatialEffectEditorStore.editingItemId === itemId &&
			spatialEffectEditorStore.editingEffectId === effectId
		) {
			stopSpatialEditing();
		}
		if (removeEffectOnItems(itemId, selectedEffectItemIds, effectId, hiddenGpuEffectIds)) {
			onedit();
			emitEditorSound('delete', editorSession.clock.isPlaying);
		}
	}

	function stopSpatialEditing(): void {
		const editingItemId = spatialEffectEditorStore.editingItemId;
		const editingEffectId = spatialEffectEditorStore.editingEffectId;
		if (editingItemId && editingEffectId) {
			colorPreviewStore.clearEffectDraft(editingItemId, editingEffectId);
		}
		spatialEffectEditorStore.stopEditing();
	}

	function isSpatialEditing(effectId: string): boolean {
		return (
			spatialEffectEditorStore.isEditing &&
			spatialEffectEditorStore.editingItemId === itemId &&
			spatialEffectEditorStore.editingEffectId === effectId
		);
	}

	function toggleSpatialEditing(effect: GpuEffect): void {
		if (!itemId || !effect.enabled || selectedEffectItemIds.length !== 1) return;
		if (isSpatialEditing(effect.id)) {
			stopSpatialEditing();
			return;
		}
		stopSpatialEditing();
		colorPreviewStore.cancelPick();
		spatialEffectEditorStore.startEditing(itemId, effect.id);
	}

	$effect(() => {
		if (!spatialEffectEditorStore.isEditing) return;
		if (spatialEffectEditorStore.editingItemId !== itemId || selectedEffectItemIds.length !== 1) {
			stopSpatialEditing();
		}
	});

	$effect(() => {
		if (!curveDraftSourceItemId || curveDraftSourceItemId === itemId) return;
		clearCurveDraft();
	});
</script>

<div
	class="flex h-full min-h-0 w-full max-w-full flex-col gap-1 overflow-x-hidden {scrollWithParent
		? 'short-scroll-effects'
		: ''}"
	role="region"
	aria-label={m.video_editor_effects()}
>
	{#if !dedicatedGpuEffectId}
		<div
			class="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] px-1 [@media(pointer:coarse)]:h-12"
		>
			<EffectPicker
				bind:value={pendingKind}
				options={effectOptions}
				ariaLabel={m.video_editor_effects_add()}
				triggerLabel={m.video_editor_effects_add()}
				searchPlaceholder={m.video_editor_effects_search()}
				emptyLabel={m.video_editor_effects_no_results()}
				disabled={selectedEffectItemIds.length === 0}
				draggable={selectedEffectItemIds.length > 0}
				dragTitle={itemId ? m.video_editor_effects_add_or_drag() : m.video_editor_effects_add()}
				onSelect={addSelectedEffect}
				onDragStart={startEffectDrag}
				onDragEnd={finishEffectDrag}
				onRemoveOption={deleteUserPreset}
				removeOptionLabel={(name) => m.video_editor_effects_preset_delete_named({ name })}
			/>
			{#if effects.length > 0}
				<Tip label={m.video_editor_effects_preset_save_current()}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="flex size-7 shrink-0 items-center justify-center rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
							aria-label={m.video_editor_effects_preset_save_current()}
							aria-expanded={showPresetSave}
							onclick={() => (showPresetSave = !showPresetSave)}
						>
							<ThemeIcon role="save" class="size-3.5" />
						</button>
					{/snippet}
				</Tip>
				<Tip
					label={allEffectsEnabled
						? m.video_editor_effects_disable_all()
						: m.video_editor_effects_enable_all()}
				>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="flex size-7 shrink-0 items-center justify-center rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
							disabled={selectedEffectItemIds.length === 0}
							aria-label={allEffectsEnabled
								? m.video_editor_effects_disable_all()
								: m.video_editor_effects_enable_all()}
							onclick={toggleAllEffects}
						>
							{#if allEffectsEnabled}<ThemeIcon role="eye-off" class="size-3.5" />{:else}<ThemeIcon
									role="eye"
									class="size-3.5"
								/>{/if}
						</button>
					{/snippet}
				</Tip>
			{/if}
		</div>
	{/if}
	{#if showPresetSave}
		<div class="flex items-center gap-1 px-1">
			<Input
				class="h-8 min-w-0 flex-1 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-2 text-xs"
				bind:value={presetName}
				maxlength={80}
				aria-label={m.video_editor_effects_preset_name()}
				placeholder={m.video_editor_effects_preset_name()}
				onkeydown={(event) => {
					if (event.key === 'Enter') saveCurrentPreset();
					if (event.key === 'Escape') showPresetSave = false;
				}}
			/>
			<button
				type="button"
				class="flex h-8 items-center gap-1 rounded bg-[var(--video-editor-primary)] px-2 text-xs font-medium text-[var(--video-editor-primary-text)] hover:bg-[var(--video-editor-primary)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-40"
				disabled={!presetName.trim() || effects.length === 0}
				onclick={saveCurrentPreset}
			>
				<ThemeIcon role="save" class="size-3" />{m.video_editor_effects_preset_save()}
			</button>
			<Tip label={m.common_cancel()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="rounded p-1.5 hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						aria-label={m.common_cancel()}
						onclick={() => (showPresetSave = false)}
					>
						<ThemeIcon role="close" class="size-3" />
					</button>
				{/snippet}
			</Tip>
		</div>
	{/if}
	{#if presetStatus}<p class="px-1 text-xs text-[var(--video-editor-muted)]" role="status">
			{presetStatus}
		</p>{/if}
	{#if !itemId || listedEffects.length === 0}
		<p class="px-1 text-xs text-[var(--video-editor-muted)]">
			{m.video_editor_effects_none()}
		</p>
	{:else}
		<ul
			class="min-h-0 flex-1 overflow-y-auto {scrollWithParent ? 'short-scroll-effect-list' : ''}"
			inert={selectedEffectItemIds.length === 0}
		>
			{#each listedEffects as effect, index (effect.id)}
				{@const pending = effect.id === PENDING_EFFECT_ID}
				{@const gpuDefinition = getGpuEffect(effect.effectId)}
				<li
					class="border-b border-[var(--video-editor-border)] bg-[var(--video-editor-panel)]"
					data-effect-id={effect.id}
					data-enabled={effect.enabled}
				>
					<ContextMenu.Root>
						<ContextMenu.Trigger>
							{#snippet child({ props })}
								<div
									{...props}
									class="flex min-h-8 items-center justify-between gap-1 bg-[var(--video-editor-panel)] px-1"
									data-effect-context-trigger
								>
									<button
										type="button"
										class="flex min-w-0 flex-1 items-center gap-1 px-1 text-start text-xs text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)]"
										class:opacity-55={!effect.enabled}
										aria-expanded={!collapsedEffects.has(effect.id)}
										onclick={() => toggleEffectCollapsed(effect.id)}
									>
										{#if collapsedEffects.has(effect.id)}
											<ThemeIcon role="chevron-right" class="size-3.5 shrink-0" />
										{:else}
											<ThemeIcon role="chevron-down" class="size-3.5 shrink-0" />
										{/if}
										<span class="truncate">{effectLabel(effect)}</span>
										{#if collapsedEffects.has(effect.id)}
											{#if !isEffectAtDefaults(effect)}
												<span
													class="inline-flex size-4 shrink-0 items-center justify-center"
													role="img"
													aria-label={m.video_editor_effects_modified()}
												>
													<span
														class="size-1.5 rounded-full bg-[var(--video-editor-primary)]"
														aria-hidden="true"
													></span>
												</span>
											{/if}
										{/if}
									</button>
									{#if pending}
										<span class="shrink-0 px-1 text-xs text-[var(--video-editor-muted)]">
											{m.video_editor_effects_applies_on_edit()}
										</span>
									{:else}
										<div class="flex shrink-0 items-center">
											<Tip
												label={effect.enabled
													? m.video_editor_effects_disable()
													: m.video_editor_effects_enable()}
											>
												{#snippet trigger(props)}
													<button
														{...props}
														type="button"
														class="flex size-[22px] items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
														aria-label={effect.enabled
															? m.video_editor_effects_disable()
															: m.video_editor_effects_enable()}
														onclick={() => toggleStackEffect(effect)}
													>
														{#if effect.enabled}
															<ThemeIcon role="eye" class="size-3.5" />
														{:else}
															<ThemeIcon role="eye-off" class="size-3.5" />
														{/if}
													</button>
												{/snippet}
											</Tip>
											<DropdownMenu.Root>
												<DropdownMenu.Trigger>
													{#snippet child({ props })}
														<Tip label={m.common_more_actions()}>
															{#snippet trigger(tipProps)}
																<button
																	{...mergeProps(props, tipProps)}
																	type="button"
																	class="flex size-[22px] items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
																	aria-label={m.video_editor_effects_more_actions({
																		name: effectLabel(effect)
																	})}
																>
																	<ThemeIcon role="more-horizontal" class="size-3.5" />
																</button>
															{/snippet}
														</Tip>
													{/snippet}
												</DropdownMenu.Trigger>
												<DropdownMenu.Content class="video-editor-theme w-52" align="end">
													<DropdownMenu.Item
														disabled={index === 0}
														onclick={() => moveStackEffect(effect.id, -1)}
													>
														{m.video_editor_effects_move_up()}
													</DropdownMenu.Item>
													<DropdownMenu.Item
														disabled={index === effects.length - 1}
														onclick={() => moveStackEffect(effect.id, 1)}
													>
														{m.video_editor_effects_move_down()}
													</DropdownMenu.Item>
													<DropdownMenu.Separator />
													<DropdownMenu.Item
														disabled={isEffectAtDefaults(effect)}
														onclick={() => resetStackEffect(effect.id)}
													>
														{m.video_editor_effects_reset()}
													</DropdownMenu.Item>
													<DropdownMenu.Separator />
													<DropdownMenu.Item onclick={() => removeStackEffect(effect.id)}>
														{m.video_editor_effects_remove()}
													</DropdownMenu.Item>
												</DropdownMenu.Content>
											</DropdownMenu.Root>
										</div>
									{/if}
								</div>
							{/snippet}
						</ContextMenu.Trigger>
						<ContextMenu.Portal>
							<ContextMenu.Content class="video-editor-theme w-52">
								<ContextMenu.Item
									disabled={index === 0}
									onclick={() => moveStackEffect(effect.id, -1)}
								>
									{m.video_editor_effects_move_up()}
								</ContextMenu.Item>
								<ContextMenu.Item
									disabled={index === effects.length - 1}
									onclick={() => moveStackEffect(effect.id, 1)}
								>
									{m.video_editor_effects_move_down()}
								</ContextMenu.Item>
								<ContextMenu.Separator />
								<ContextMenu.Item
									disabled={isEffectAtDefaults(effect)}
									onclick={() => resetStackEffect(effect.id)}
								>
									{m.video_editor_effects_reset()}
								</ContextMenu.Item>
								<ContextMenu.Item onclick={() => toggleStackEffect(effect)}>
									{effect.enabled
										? m.video_editor_effects_disable()
										: m.video_editor_effects_enable()}
								</ContextMenu.Item>
								<ContextMenu.Separator />
								<ContextMenu.Item
									class="text-red-300 focus:text-red-200"
									onclick={() => removeStackEffect(effect.id)}
								>
									{m.video_editor_effects_remove()}
								</ContextMenu.Item>
							</ContextMenu.Content>
						</ContextMenu.Portal>
					</ContextMenu.Root>
					{#if !collapsedEffects.has(effect.id)}
						<div class="px-2 pb-1.5" class:opacity-55={!effect.enabled}>
							{#if gpuDefinition}
								{@const resolvedEffect = resolvedGpuEffect(effect)}
								{@const recovery = gpuRecovery(resolvedEffect)}
								{@const recoveryId = `${panelId}-gpu-recovery-${effect.id}`}
								{#if getSpatialPointEffectConfig(effect.effectId)}
									<button
										type="button"
										class="mt-1 flex h-7 w-full items-center justify-center gap-1.5 rounded border border-[var(--video-editor-border)] px-2 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:h-11 {isSpatialEditing(
											effect.id
										)
											? 'border-[var(--video-editor-primary)] bg-[var(--video-editor-primary)] text-[var(--video-editor-primary-text)] hover:bg-[var(--video-editor-primary)]'
											: ''}"
										disabled={!effect.enabled || selectedEffectItemIds.length !== 1}
										aria-pressed={isSpatialEditing(effect.id)}
										aria-label={isSpatialEditing(effect.id)
											? m.video_editor_spatial_stop_editing({
													effect: effectLabel(effect)
												})
											: m.video_editor_spatial_edit_center({
													effect: effectLabel(effect)
												})}
										onclick={() => toggleSpatialEditing(effect)}
									>
										<ProtectedIcon icon="editor-focus" class="size-3.5" />
										{isSpatialEditing(effect.id)
											? m.video_editor_spatial_editing_center()
											: m.video_editor_spatial_edit_center_short()}
									</button>
								{/if}
								{#if effect.effectId === 'gpu-lut'}
									<div class="mt-1 flex items-center gap-1">
										<Tip label={m.video_editor_effects_lut_size_note()}>
											{#snippet trigger(props)}
												<button
													{...props}
													type="button"
													class="h-[25px] min-w-0 flex-1 truncate rounded border border-[var(--video-editor-border)] px-2 text-start text-[11px] hover:bg-[var(--video-editor-control-hover)]"
													onclick={() => importLut(effect)}
													>{typeof effect.params.lutName === 'string' &&
													effect.params.lutName.length > 0
														? effect.params.lutName
														: m.video_editor_effects_choose_lut()}</button
												>
											{/snippet}
										</Tip>
										{#if typeof effect.params.lutName === 'string' && effect.params.lutName.length > 0}
											<Tip label={m.video_editor_effects_lut_reset()}>
												{#snippet trigger(props)}
													<button
														{...props}
														type="button"
														class="flex size-[22px] shrink-0 items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)]"
														aria-label={m.video_editor_effects_lut_reset()}
														onclick={() => resetLut(effect)}
														><ThemeIcon role="undo" class="size-3" /></button
													>
												{/snippet}
											</Tip>
										{/if}
									</div>
									{#if lutStatusEffectId === effect.id && lutStatus}
										<p class="mt-0.5 text-xs text-[var(--video-editor-muted)]" role="status">
											{lutStatus}
										</p>
									{/if}
								{/if}
								{#if effect.effectId === 'gpu-curves'}
									<GpuCurvesEditor
										gpuEffect={resolvedEffect}
										ondraft={(params) => draftCurveParams(resolvedEffect, params)}
										oncommit={(params) => commitCurveParams(effect, params)}
									/>
								{:else if effect.effectId === 'gpu-secondary-qualifier' && gpuDefinition}
									<GpuQualifierPanel
										effectLabel={effectLabel(effect)}
										definition={gpuDefinition}
										values={resolvedEffect.params}
										disabled={!effect.enabled}
										oncommit={(paramName, value) => commitGpuParam(effect, paramName, value)}
										ondraft={(params) => draftCurveParams(resolvedEffect, params)}
										keyframe={(paramName) => effectKeyframeControl(effect, paramName)}
									/>
								{:else if effect.effectId === 'gpu-power-window' && gpuDefinition}
									<GpuPowerWindowPanel
										effectLabel={effectLabel(effect)}
										definition={gpuDefinition}
										values={resolvedEffect.params}
										disabled={!effect.enabled}
										oncommit={(paramName, value) => commitGpuParam(effect, paramName, value)}
										oncommitmany={(updates) => commitGpuParams(effect, updates)}
										ondraft={(params) => draftCurveParams(resolvedEffect, params)}
										keyframe={(paramName) => effectKeyframeControl(effect, paramName)}
									/>
								{:else if effect.effectId === 'gpu-gradient-map' && gpuDefinition}
									<GpuGradientMapPanel
										effectLabel={effectLabel(effect)}
										definition={gpuDefinition}
										values={resolvedEffect.params}
										disabled={!effect.enabled}
										oncommit={(paramName, value) => commitGpuParam(effect, paramName, value)}
										ondraft={(params) => draftCurveParams(resolvedEffect, params)}
										keyframe={(paramName) => effectKeyframeControl(effect, paramName)}
									/>
								{:else}
									<div class="mt-1 flex flex-col gap-1">
										{#if recovery}
											<p
												id={recoveryId}
												role="status"
												class="mb-1 text-xs leading-relaxed text-[var(--video-editor-muted)]"
											>
												{recovery.message}
											</p>
										{/if}
										{#each gpuDefinition.schema as param (param.name)}
											{#if !param.visibleWhen || param.visibleWhen(effect.params)}
												<GpuParamControl
													{param}
													value={resolvedEffect.params[param.name]}
													descriptionId={recovery?.params.includes(param.name)
														? recoveryId
														: undefined}
													effectLabel={effectLabel(effect)}
													oncommit={(value) => commitGpuParam(effect, param.name, value)}
													ondraft={(params) => draftCurveParams(resolvedEffect, params)}
													keyframe={effectKeyframeControl(effect, param.name)}
												/>
											{/if}
										{/each}
									</div>
								{/if}
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>
{#if itemId && showScopes}<ColorScopes {itemId} />{/if}

<style>
	@media (max-height: 600px) {
		.short-scroll-effects {
			height: auto;
			min-height: 100%;
			overflow: visible;
		}

		.short-scroll-effects .short-scroll-effect-list {
			flex: none;
			overflow: visible;
		}
	}
</style>
