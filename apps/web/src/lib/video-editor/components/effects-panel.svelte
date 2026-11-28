<!--
	Effects panel: per-clip effect stack — CSS-filter color/blur effects plus
	the GPU catalog (WebGL2 pipeline).
	Sliders draft locally and commit one undoable update on release.
-->
<script lang="ts">
	import { isAbortError } from '$lib/video-editor/errors';
	import { onDestroy, onMount } from 'svelte';
	import { ContextMenu } from 'bits-ui';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { m } from '$lib/paraglide/messages';
	import { Input } from '$lib/components/ui/input';
	import { SliderRow } from '$lib/components/editor-density';
	import AppSelect from '$lib/components/app-select.svelte';
	import { ThemeIcon, ProtectedIcon } from '$lib/themes/icons';
	import {
		EFFECT_DEFINITIONS,
		type GpuEffect,
		type ItemEffect,
		type ItemType
	} from '$lib/video-editor/effects/types';
	import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
	import { autoKeyframeStore } from '$lib/video-editor/timeline/stores/auto-keyframe-store.svelte';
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
		setGpuEffectDataOnItems,
		updateEffect
	} from '$lib/video-editor/timeline/actions/effects';
	import {
		getGpuCategoriesWithEffects,
		getGpuEffect
	} from '$lib/video-editor/effects/gpu/registry';
	import { gpuEffectLabel } from '$lib/video-editor/effects/gpu/i18n';
	import ColorScopes from './color-scopes.svelte';
	import ColorWorkspace from './color-workspace.svelte';
	import GpuCurvesEditor from '$lib/components/editor-color-curves.svelte';
	import GpuGradientMapPanel from './gpu-gradient-map-panel.svelte';
	import GpuParamControl from './gpu-param-control.svelte';
	import { executeAtomic } from '$lib/video-editor/timeline/commands/command-store.svelte';
	import GpuPowerWindowPanel from './gpu-power-window-panel.svelte';
	import GpuQualifierPanel from './gpu-qualifier-panel.svelte';
	import EffectPicker, { type EffectPickerOption } from './effect-picker.svelte';
	import type { GpuParamValue } from '$lib/video-editor/effects/gpu/types';
	import {
		clearEffectDragData,
		setEffectDragData,
		type EffectDragData,
		type EffectTemplate
	} from '$lib/video-editor/timeline/effect-drop';
	import {
		BUILT_IN_EFFECT_PRESETS,
		effectTemplatesFromItems,
		loadEffectPresets,
		persistEffectPresets,
		removeEffectPreset,
		saveEffectPreset,
		type EffectPreset
	} from '$lib/video-editor/effects/effect-presets';
	import {
		removeKeyframe,
		setAnimatedProperty,
		setKeyframe
	} from '$lib/video-editor/timeline/actions/keyframes';
	import {
		effectKeyframeValue,
		getGpuEffectKeyframeProperty,
		resolveAnimatedEffectsAt
	} from '$lib/video-editor/effects/effect-keyframes';
	import { colorPreviewStore } from '$lib/video-editor/effects/color-preview-store.svelte';
	import { editorSession } from '$lib/video-editor/editor.svelte';
	import { emitEditorSound } from '$lib/video-editor/sounds/editor-sounds';
	import { getSpatialPointEffectConfig } from '$lib/video-editor/effects/spatial-point-editor';
	import { spatialEffectEditorStore } from '$lib/video-editor/preview/spatial-effect-editor.svelte';
	import { resolveEditableColorTargetIds } from '$lib/video-editor/effects/color-targets';

	let {
		itemId,
		itemIds = [],
		onedit,
		showColorTools = false,
		showScopes = false,
		gpuOnly = false,
		hiddenGpuEffectIds = [],
		visibleGpuEffectIds,
		dedicatedGpuEffectId,
		scrollWithParent = false
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
		showColorTools?: boolean;
		showScopes?: boolean;
		gpuOnly?: boolean;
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
		(item?.effects ?? []).filter(
			(effect) =>
				(!gpuOnly || effect.type === 'gpu') &&
				(visibleGpuEffects === null || effect.type === 'gpu') &&
				(effect.type !== 'gpu' || gpuEffectVisible(effect.effectId))
		)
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
	const dedicatedGpuEffectLabel = $derived(
		dedicatedGpuEffect ? gpuEffectLabel(dedicatedGpuEffect) : dedicatedGpuEffectId
	);
	const dedicatedAddLabel = $derived(
		dedicatedGpuEffectLabel
			? `${m.video_editor_effects_add()} · ${dedicatedGpuEffectLabel}`
			: m.video_editor_effects_add()
	);

	const panelId = $props.id();

	/** In-flight slider values so dragging stays smooth before the undoable commit. */
	let draftAmounts = $state<Record<string, number>>({});
	let pendingKind = $state('brightness');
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

	const typeLabels = $derived<Record<Exclude<ItemType, 'gpu'>, string>>({
		brightness: m.video_editor_effects_brightness(),
		contrast: m.video_editor_effects_contrast(),
		saturation: m.video_editor_effects_saturation(),
		'hue-rotate': m.video_editor_effects_hue_rotate(),
		sepia: m.video_editor_effects_sepia(),
		grayscale: m.video_editor_effects_grayscale(),
		invert: m.video_editor_effects_invert(),
		blur: m.video_editor_effects_blur()
	});

	const gpuCategories = $derived(getGpuCategoriesWithEffects());
	const gpuCategoryLabels = $derived<Record<string, string>>({
		color: m.video_editor_gpu_category_color(),
		blur: m.video_editor_gpu_category_blur(),
		distort: m.video_editor_gpu_category_distort(),
		stylize: m.video_editor_gpu_category_stylize(),
		keying: m.video_editor_gpu_category_keying(),
		shader: m.video_editor_shader_title()
	});
	const builtInPresetLabels = $derived<Record<string, string>>({
		'trigger-wave-layer': m.video_editor_effect_preset_trigger_wave_layer(),
		crt: m.video_editor_effect_preset_crt(),
		'retro-tv': m.video_editor_effect_preset_retro_tv(),
		vintage: m.video_editor_effect_preset_vintage(),
		noir: m.video_editor_effect_preset_noir(),
		cold: m.video_editor_effect_preset_cold(),
		warm: m.video_editor_effect_preset_warm(),
		dramatic: m.video_editor_effect_preset_dramatic(),
		faded: m.video_editor_effect_preset_faded()
	});

	const effectOptions = $derived<EffectPickerOption[]>([
		...(gpuOnly || visibleGpuEffects !== null
			? []
			: EFFECT_DEFINITIONS.map((definition) => ({
					value: definition.type,
					label: typeLabels[definition.type],
					group: m.video_editor_effects_basic(),
					cssEffect: definition.type,
					cssAmount: definition.defaultAmount
				}))),
		...gpuCategories.flatMap((group) =>
			group.effects
				.filter((definition) => gpuEffectVisible(definition.id))
				.map((definition) => ({
					value: `gpu:${definition.id}`,
					label: gpuEffectLabel(definition),
					group: gpuCategoryLabels[group.category],
					gpuEffectId: definition.id
				}))
		),
		...BUILT_IN_EFFECT_PRESETS.filter((preset) => presetIsVisible(preset.effects)).map(
			(preset) => ({
				value: `preset:${preset.id}`,
				label: builtInPresetLabels[preset.id] ?? preset.name,
				group: m.video_editor_effects_presets(),
				previewEffects: preset.effects
			})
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

	function definitionFor(type: string) {
		return EFFECT_DEFINITIONS.find((entry) => entry.type === type);
	}

	function presetIsVisible(templates: readonly EffectTemplate[]): boolean {
		return templates.every(
			(template) =>
				(!gpuOnly || template.kind === 'gpu') &&
				(visibleGpuEffects === null || template.kind === 'gpu') &&
				(template.kind !== 'gpu' || gpuEffectVisible(template.effectId))
		);
	}

	function addSelectedEffect(kind: string): void {
		pendingKind = kind;
		const templates = pendingEffectTemplates(kind);
		if (templates.length > 0 && addEffectTemplates(selectedEffectItemIds, templates)) onedit();
	}

	function pendingEffectTemplates(kind = pendingKind): EffectTemplate[] {
		if (kind.startsWith('gpu:')) {
			const effectId = kind.slice(4);
			return getGpuEffect(effectId) && gpuEffectVisible(effectId)
				? [{ kind: 'gpu', effectId }]
				: [];
		}
		if (kind.startsWith('preset:')) {
			return (
				BUILT_IN_EFFECT_PRESETS.find((preset) => preset.id === kind.slice(7))?.effects ?? []
			).map(cloneTemplate);
		}
		if (kind.startsWith('user-preset:')) {
			return (userPresets.find((preset) => preset.id === kind.slice(12))?.effects ?? []).map(
				cloneTemplate
			);
		}
		const definition = definitionFor(kind);
		return definition ? [{ kind: 'css', effectType: definition.type }] : [];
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
		return template.kind === 'gpu'
			? {
					...template,
					params: template.params ? { ...template.params } : undefined
				}
			: { ...template };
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
		if (pendingKind === value) pendingKind = 'brightness';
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

	function commitAmount(effectId: string, amount: number): void {
		if (!itemId) return;
		if (updateEffect(itemId, effectId, { amount })) onedit();
		delete draftAmounts[effectId];
	}

	function resolvedGpuEffect(effect: GpuEffect): GpuEffect {
		const resolved = resolvedEffects.find((candidate) => candidate.id === effect.id);
		return resolved?.type === 'gpu' ? resolved : effect;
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
						autoKeyframeStore.isEnabled(itemId, property)
					)
				: setGpuEffectParam(itemId, effect.id, paramName, value);
		if (updated) onedit();
	}

	function commitGpuParams(effect: GpuEffect, updates: Record<string, GpuParamValue>): void {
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
								autoKeyframeStore.isEnabled(itemId, property)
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
			autoEnabled: autoKeyframeStore.isEnabled(itemId, property),
			hasTrack: Boolean(track?.frames.length),
			atCurrentFrame: relativeFrame !== null && Boolean(track?.frames.includes(relativeFrame)),
			canKeyframe: displayItemEditable && relativeFrame !== null,
			onToggleAuto: () => autoKeyframeStore.toggle(itemId, property),
			onToggleKeyframe: () => toggleEffectKeyframe(effect, paramName)
		};
	}

	async function importLut(effect: GpuEffect): Promise<void> {
		if (!itemId) return;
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
				await import('$lib/video-editor/effects/gpu/lut');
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
		if (effect.type !== 'gpu') return typeLabels[effect.type];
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
	{#if showColorTools}<ColorWorkspace {itemId} {itemIds} {onedit} />{/if}
	{#if !dedicatedGpuEffectId || effects.length > 0}
		<div
			class="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] px-1 [@media(pointer:coarse)]:h-12"
		>
			{#if dedicatedGpuEffectId}
				<button
					type="button"
					class="flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-40 [@media(pointer:coarse)]:h-11"
					disabled={selectedEffectItemIds.length === 0 || !dedicatedGpuEffect}
					aria-label={dedicatedAddLabel}
					title={dedicatedAddLabel}
					onclick={() => addSelectedEffect(`gpu:${dedicatedGpuEffectId}`)}
				>
					<ThemeIcon role="add" class="size-3.5 shrink-0" />
					<span class="truncate">{dedicatedAddLabel}</span>
				</button>
			{:else}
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
			{/if}
			{#if effects.length > 0}
				<button
					type="button"
					class="flex size-7 shrink-0 items-center justify-center rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
					aria-label={m.video_editor_effects_preset_save_current()}
					title={m.video_editor_effects_preset_save_current()}
					aria-expanded={showPresetSave}
					onclick={() => (showPresetSave = !showPresetSave)}
				>
					<ThemeIcon role="save" class="size-3.5" />
				</button>
				<button
					type="button"
					class="flex size-7 shrink-0 items-center justify-center rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
					disabled={selectedEffectItemIds.length === 0}
					aria-label={allEffectsEnabled
						? m.video_editor_effects_disable_all()
						: m.video_editor_effects_enable_all()}
					title={allEffectsEnabled
						? m.video_editor_effects_disable_all()
						: m.video_editor_effects_enable_all()}
					onclick={toggleAllEffects}
				>
					{#if allEffectsEnabled}<ThemeIcon role="eye-off" class="size-3.5" />{:else}<ThemeIcon
							role="eye"
							class="size-3.5"
						/>{/if}
				</button>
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
			<button
				type="button"
				class="rounded p-1.5 hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
				aria-label={m.common_cancel()}
				title={m.common_cancel()}
				onclick={() => (showPresetSave = false)}
			>
				<ThemeIcon role="close" class="size-3" />
			</button>
		</div>
	{/if}
	{#if presetStatus}<p class="px-1 text-[10px] text-[var(--video-editor-muted)]" role="status">
			{presetStatus}
		</p>{/if}
	{#if dedicatedGpuEffectId && effects.length === 0}
		<div class="flex min-h-0 flex-1 items-center justify-center p-4 text-center">
			<div class="flex max-w-64 flex-col items-center gap-2">
				<p class="text-xs font-medium text-[var(--video-editor-text)]">
					{dedicatedGpuEffectLabel}
				</p>
				<button
					type="button"
					class="flex min-h-8 items-center justify-center gap-1.5 rounded-md bg-[var(--video-editor-primary)] px-3 text-xs font-medium text-[var(--video-editor-primary-text)] hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-40 [@media(pointer:coarse)]:min-h-11"
					disabled={selectedEffectItemIds.length === 0 || !dedicatedGpuEffect}
					onclick={() => addSelectedEffect(`gpu:${dedicatedGpuEffectId}`)}
				>
					<ThemeIcon role="add" class="size-3.5" />
					{dedicatedAddLabel}
				</button>
			</div>
		</div>
	{:else if !itemId || effects.length === 0}
		<p class="px-1 text-xs text-[var(--video-editor-muted)]">
			{m.video_editor_effects_none()}
		</p>
	{:else}
		<ul
			class="min-h-0 flex-1 overflow-y-auto {scrollWithParent ? 'short-scroll-effect-list' : ''}"
			inert={selectedEffectItemIds.length === 0}
		>
			{#each effects as effect, index (effect.id)}
				{@const definition = definitionFor(effect.type)}
				{@const gpuDefinition = effect.type === 'gpu' ? getGpuEffect(effect.effectId) : undefined}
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
											{#if effect.type !== 'gpu' && definition}
												<span class="shrink-0 font-mono text-[10px]"
													>{(draftAmounts[effect.id] ?? effect.amount).toFixed(
														definition.step < 1 ? 2 : 0
													)}</span
												>{/if}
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
									<div class="flex shrink-0 items-center">
										<button
											type="button"
											class="flex size-[22px] items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
											aria-label={effect.enabled
												? m.video_editor_effects_disable()
												: m.video_editor_effects_enable()}
											title={effect.enabled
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
										<DropdownMenu.Root>
											<DropdownMenu.Trigger>
												{#snippet child({ props })}
													<button
														{...props}
														type="button"
														class="flex size-[22px] items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
														aria-label={effectLabel(effect)}
														title={effectLabel(effect)}
													>
														<ThemeIcon role="more-horizontal" class="size-3.5" />
													</button>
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
							{#if definition && effect.type !== 'gpu'}
								<SliderRow
									class="mt-1"
									showLabel={false}
									label={`${typeLabels[effect.type]} — ${m.video_editor_effects_amount()}`}
									min={definition.min}
									max={definition.max}
									step={definition.step}
									precision={definition.step < 1 ? 2 : 0}
									value={draftAmounts[effect.id] ?? effect.amount}
									onValueChange={(value) => {
										draftAmounts[effect.id] = value;
									}}
									onValueCommit={(value) => commitAmount(effect.id, value)}
								/>
							{/if}
							{#if gpuDefinition && effect.type === 'gpu'}
								{@const resolvedEffect = resolvedGpuEffect(effect)}
								{@const recovery = gpuRecovery(resolvedEffect)}
								{@const recoveryId = `${panelId}-gpu-recovery-${effect.id}`}
								{#if getSpatialPointEffectConfig(effect.effectId)}
									<button
										type="button"
										class="mt-1 flex h-7 w-full items-center justify-center gap-1.5 rounded border border-[var(--video-editor-border)] px-2 text-xs hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:h-11 {isSpatialEditing(
											effect.id
										)
											? 'border-[oklch(0.66_0.14_45)] bg-[var(--video-editor-primary)] text-[var(--video-editor-primary-text)] hover:bg-[var(--video-editor-primary)]'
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
										<button
											type="button"
											class="h-[25px] min-w-0 flex-1 truncate rounded border border-[var(--video-editor-border)] px-2 text-start text-[11px] hover:bg-[var(--video-editor-control-hover)]"
											title={m.video_editor_effects_lut_size_note()}
											onclick={() => importLut(effect)}
											>{typeof effect.params.lutName === 'string' &&
											effect.params.lutName.length > 0
												? effect.params.lutName
												: m.video_editor_effects_choose_lut()}</button
										>
										{#if typeof effect.params.lutName === 'string' && effect.params.lutName.length > 0}
											<button
												type="button"
												class="flex size-[22px] shrink-0 items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)]"
												aria-label={m.video_editor_effects_lut_reset()}
												title={m.video_editor_effects_lut_reset()}
												onclick={() => resetLut(effect)}
												><ThemeIcon role="undo" class="size-3" /></button
											>
										{/if}
									</div>
									{#if lutStatusEffectId === effect.id && lutStatus}
										<p class="mt-0.5 text-[10px] text-[var(--video-editor-muted)]" role="status">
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
