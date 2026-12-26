<script lang="ts">
	import { imageEditorMixedValue, useImageEditor } from '../editor.svelte';
	import { defaultImageAdjustments } from '../document';
	import { defaultTextCurve } from '../effects';
	import { Input } from '@openpost/ui/components/input';
	import { Button } from '@openpost/ui/components/button';
	import { SliderRow } from '#lib/components/editor-density/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import * as Collapsible from '@openpost/ui/components/collapsible';
	import IconTooltip from './icon-tooltip.svelte';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import ImageColorWorkspace from './image-color-workspace.svelte';
	import LayerEffectsPanel from './layer-effects-panel.svelte';
	import LensEffectProperties from './lens-effect-properties.svelte';
	import AnimationProperties from './animation-properties.svelte';
	import PageBackgroundEditor from './page-background-editor.svelte';
	import TextContentProperties from './text-content-properties.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import {
		EDITOR_COLOR_GRADE_PRESETS,
		editorColorGradePresetLabel
	} from '#lib/editor-color-grade/presets.ts';
	import type {
		ImageEditorImageAdjustments,
		ImageEditorLayer,
		ImageEditorTextCurveType
	} from '../types';
	import {
		IMAGE_EDITOR_ALIGN_ACTIONS,
		imageEditorAlignActionDisabledReason,
		imageEditorAlignActionEnabled,
		runImageEditorAlignAction
	} from '../layer-align';

	let {
		onOpenMedia = () => undefined,
		onOpenLayers,
		onAIEdit,
		colorWorkspace = false
	}: {
		onOpenMedia?: () => void;
		onOpenLayers?: () => void;
		onAIEdit?: () => void;
		colorWorkspace?: boolean;
	} = $props();

	const editor = useImageEditor();
	// Hold inspector swaps until pointer release during canvas drags so pressing down on a layer
	// never stalls the first drag frame with a full inspector mount.
	let inspectorLayers = $state.raw<ImageEditorLayer[]>(editor.selectedLayers);
	let inspectorTransform = $state.raw(editor.selectedTransform);
	$effect.pre(() => {
		const nextLayers = editor.selectedLayers;
		const nextTransform = editor.selectedTransform;
		if (editor.canvasPointerActive) return;
		inspectorLayers = nextLayers;
		inspectorTransform = nextTransform;
	});
	let layer = $derived(inspectorLayers[0] ?? null);
	/** A mixed selection shows only shared properties, never one layer type's controls. */
	let singleType = $derived(inspectorLayers.every((item) => item.type === layer?.type));
	let layerLocked = $derived(layer ? editor.isLayerLocked(layer.id) : false);
	let selectionLocked = $derived(inspectorLayers.every((item) => editor.isLayerLocked(item.id)));
	let cropOpen = $state(false);
	let layerActionsOpen = $state(false);
	let transformOpen = $state(false);
	let textDetailsOpen = $state(false);
	let adjustmentsOpen = $state(false);
	let aspectLocked = $state(true);
	let brandColors = $derived(editor.brandKit?.colors ?? []);
	let selectedTransform = $derived(inspectorTransform);
	let mixedOpacity = $derived(imageEditorMixedValue(inspectorLayers.map((item) => item.opacity)));
	const imageAdjustmentKeys = [
		'brightness',
		'contrast',
		'saturation',
		'temperature',
		'tint',
		'vibrance',
		'hue',
		'exposure',
		'highlights',
		'shadows',
		'blur'
	] satisfies Array<Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>>;
	let applicationFeedback = $state('');
	let previousSelectionCount = 0;

	$effect(() => {
		const selectionCount = inspectorLayers.length;
		if (selectionCount > 1 && previousSelectionCount <= 1) transformOpen = true;
		previousSelectionCount = selectionCount;
	});

	function partialApplicationMessage(result: {
		applied: number;
		skippedLocked: number;
		skippedUnsupported: number;
	}): string {
		if (result.skippedLocked || result.skippedUnsupported) {
			return m.image_editor_partial_application({
				applied: result.applied,
				locked: result.skippedLocked,
				unsupported: result.skippedUnsupported
			});
		}
		return m.image_editor_applied_to_layers({ count: result.applied });
	}

	function numberValue(event: Event, fallback: number): number {
		// An emptied field is someone about to type a new number, not a zero.
		const typed =
			event.currentTarget instanceof HTMLInputElement ? event.currentTarget.value.trim() : '';
		const value = typed === '' ? Number.NaN : Number(typed);
		return Number.isFinite(value) ? value : fallback;
	}

	function updateNumericTransform(key: 'x' | 'y' | 'width' | 'height', event: Event): void {
		if (!layer || !selectedTransform) return;
		const value = numberValue(event, selectedTransform[key]);
		if (editor.selectedLayers.length > 1) {
			applicationFeedback = partialApplicationMessage(
				editor.updateSelectedTransform(key, value, aspectLocked)
			);
			return;
		}
		if (key === 'x' || key === 'y' || !aspectLocked) {
			editor.updateTransform(layer.id, {
				[key]: key === 'x' || key === 'y' ? value : Math.max(1, value)
			});
			return;
		}
		const ratio = layer.transform.width / Math.max(1, layer.transform.height);
		editor.updateTransform(
			layer.id,
			key === 'width'
				? {
						width: Math.max(1, value),
						height: Math.max(1, value / Math.max(0.0001, ratio))
					}
				: { height: Math.max(1, value), width: Math.max(1, value * ratio) }
		);
	}

	function updateSelectedTransform(
		key: 'rotation' | 'flip_x' | 'flip_y',
		value: number | boolean
	): void {
		if (!layer || !selectedTransform) return;
		if (editor.selectedLayers.length > 1) {
			applicationFeedback = partialApplicationMessage(editor.updateSelectedTransform(key, value));
			return;
		}
		editor.updateTransform(layer.id, { [key]: value });
	}

	function updateSelectedOpacityPercent(percent: number): void {
		const result = editor.updateSelectedOpacity(percent / 100);
		applicationFeedback = partialApplicationMessage(result);
	}

	function updateCrop(key: 'x' | 'y' | 'width' | 'height', event: Event, fallback: number): void {
		if (!layer?.image) return;
		const value = numberValue(event, fallback * 100) / 100;
		const crop = { ...layer.image.crop, [key]: value };
		crop.width = Math.min(1, Math.max(0.01, crop.width));
		crop.height = Math.min(1, Math.max(0.01, crop.height));
		crop.x = Math.min(1 - crop.width, Math.max(0, crop.x));
		crop.y = Math.min(1 - crop.height, Math.max(0, crop.y));
		editor.updateLayer(layer.id, { image: { ...layer.image, crop } }, `image-crop:${layer.id}`);
	}

	function cropValue(key: 'x' | 'y' | 'width' | 'height'): number {
		return layer?.image?.crop[key] ?? (key === 'width' || key === 'height' ? 1 : 0);
	}

	/** One drag or one run of typing shares a key, so Undo reverts it in a single step. */
	function updateText(
		updates: Partial<NonNullable<ImageEditorLayer['text']>>,
		gesture?: string
	): void {
		if (!layer?.text) return;
		editor.updateLayer(
			layer.id,
			{ text: { ...layer.text, ...updates } },
			gesture && `${gesture}:${layer.id}`
		);
	}

	function defaultTextStrokeWidth(): number {
		return Math.max(1, Math.round((layer?.text?.font_size ?? 32) / 24));
	}

	function setTextCurveType(type: ImageEditorTextCurveType): void {
		if (!layer?.text || !editor.document || layerLocked) return;
		editor.mutate('Change text curve', (document) => {
			const current = document.pages
				.find((page) => page.id === editor.activePageID)
				?.layers.find((candidate) => candidate.id === layer?.id);
			if (!current?.text) return;
			const previousType = current.text.curve?.type ?? 'none';
			current.text.curve = {
				...(current.text.curve ?? defaultTextCurve()),
				type
			};
			if (type !== 'circle' && type !== 'ellipse') return;
			const nextHeight =
				type === 'circle'
					? current.transform.width
					: previousType === 'circle'
						? current.transform.width * 0.55
						: Math.max(current.transform.height, current.transform.width * 0.55);
			const centerY = current.transform.y + current.transform.height / 2;
			current.transform.height = nextHeight;
			current.transform.y = Math.max(
				0,
				Math.min(editor.activePageDimensions.height - nextHeight, centerY - nextHeight / 2)
			);
		});
	}

	function updateCurveStrength(percent: number): void {
		const text = layer?.text;
		const curve = text?.curve;
		if (!layer || !text || !curve) return;
		editor.updateLayer(
			layer.id,
			{
				text: {
					...text,
					curve: { ...curve, strength: percent / 100 }
				}
			},
			`text-curve-strength:${layer.id}`
		);
	}

	function updateCurveOffset(percent: number): void {
		const text = layer?.text;
		const curve = text?.curve;
		if (!layer || !text || !curve) return;
		editor.updateLayer(
			layer.id,
			{
				text: {
					...text,
					curve: { ...curve, offset: percent / 100 }
				}
			},
			`text-curve-offset:${layer.id}`
		);
	}

	type AdjustmentControl = readonly [
		string,
		Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		number,
		number
	];

	const toneControls: AdjustmentControl[] = [
		[m.common_brightness(), 'brightness', -1, 1],
		[m.common_exposure(), 'exposure', -1, 1],
		[m.common_contrast(), 'contrast', -1, 1],
		[m.common_highlights(), 'highlights', -1, 1],
		[m.common_shadows(), 'shadows', -1, 1]
	];
	const colorControls: AdjustmentControl[] = [
		[m.common_temperature(), 'temperature', -1, 1],
		[m.common_tint(), 'tint', -1, 1],
		[m.common_vibrance(), 'vibrance', -1, 1],
		[m.common_saturation(), 'saturation', -1, 1],
		[m.common_hue(), 'hue', -1, 1]
	];
	const detailControls: AdjustmentControl[] = [[m.common_blur(), 'blur', 0, 1]];
	const adjustmentGroups = [
		{ label: m.image_editor_tone(), controls: toneControls },
		{ label: m.image_editor_color(), controls: colorControls },
		{ label: m.image_editor_detail(), controls: detailControls }
	];

	function previewAdjustment(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		value: number
	): void {
		if (!layer?.image) return;
		editor.previewImageAdjustment([layer.id], key, value);
	}

	function commitAdjustment(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		value: number
	): void {
		previewAdjustment(key, value);
		editor.commitImageAdjustmentGesture();
	}

	function applyLook(adjustments: Partial<ImageEditorImageAdjustments>): void {
		if (!layer?.image) return;
		editor.updateLayer(layer.id, {
			image: {
				...layer.image,
				adjustments: { ...defaultImageAdjustments(), ...adjustments }
			}
		});
	}

	function lookIsActive(adjustments: Partial<ImageEditorImageAdjustments>): boolean {
		const image = layer?.image;
		if (!image) return false;
		const target = { ...defaultImageAdjustments(), ...adjustments };
		return imageAdjustmentKeys.every(
			(key) => Math.abs(image.adjustments[key] - target[key]) < 0.001
		);
	}
</script>

{#snippet clearButton(label: string, onclick: () => void)}
	<Button
		variant="ghost"
		size="xs"
		class="h-6 px-2 text-xs text-muted-foreground [@media(pointer:coarse)]:min-h-11"
		disabled={!editor.canEdit || layerLocked}
		{onclick}
	>
		{label}
	</Button>
{/snippet}

<div class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
	<div
		class="flex min-h-9 items-center gap-2 border-b px-3 [@media(pointer:coarse)]:min-h-11 {onOpenLayers
			? 'py-0'
			: 'py-1'}"
	>
		<h2 class="min-w-0 flex-1 text-sm font-semibold text-foreground">
			{colorWorkspace ? m.image_editor_color() : m.common_properties()}
		</h2>
		{#if colorWorkspace && onOpenLayers}
			<Button variant="ghost" size="xs" onclick={onOpenLayers}>
				<ProtectedIcon icon="editor-layers" />
				{m.image_editor_layers()}
			</Button>
		{/if}
	</div>
	<div
		class={colorWorkspace
			? 'min-h-0 min-w-0 flex-1 overflow-hidden'
			: 'image-editor-properties-scroll min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto p-3'}
	>
		{#if colorWorkspace}
			<ImageColorWorkspace />
		{:else if !layer}
			<PageBackgroundEditor {onOpenMedia} />
		{:else}
			<div class="space-y-3.5">
				<div
					class="flex flex-wrap items-center gap-0.5 border-b pb-2.5 [@media(pointer:coarse)]:gap-0"
					role="toolbar"
					aria-label={m.image_editor_align()}
					data-testid="image-editor-align-row"
				>
					{#each IMAGE_EDITOR_ALIGN_ACTIONS as action (action.id)}
						{#if action.separatorBefore}
							<span class="mx-1 h-4 w-px bg-border [@media(pointer:coarse)]:mx-0" aria-hidden="true"
							></span>
						{/if}
						<IconTooltip
							label={action.label()}
							hint={imageEditorAlignActionDisabledReason(editor, action)}
						>
							{#snippet trigger(props)}
								<Button
									{...props}
									variant="ghost"
									size="icon-sm"
									class="size-7 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [@media(pointer:coarse)]:size-11"
									aria-label={action.label()}
									aria-disabled={!imageEditorAlignActionEnabled(editor, action)}
									onclick={() => runImageEditorAlignAction(editor, action)}
								>
									<ProtectedIcon icon={action.icon} />
								</Button>
							{/snippet}
						</IconTooltip>
					{/each}
				</div>
				{#if applicationFeedback}
					<p
						class="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs"
						role="status"
					>
						{applicationFeedback}
					</p>
				{/if}
				{#if singleType && layer.image?.animation}
					<!-- An animated layer's frames are its main edit, so they lead the inspector. -->
					{#key layer.id}<AnimationProperties {layer} />{/key}
				{/if}
				{#if singleType && layer.type === 'text' && layer.text}
					<TextContentProperties {layer}>
						<Collapsible.Root bind:open={textDetailsOpen} class="border-t pt-2.5">
							<Collapsible.Trigger>
								{#snippet child({ props })}
									<button
										{...props}
										type="button"
										class="-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 text-start text-xs font-semibold hover:bg-muted"
									>
										<span class="min-w-0 flex-1">{m.common_more_options()}</span>
										<ThemeIcon
											role="chevron-down"
											class={`size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none ${textDetailsOpen ? 'rotate-180' : ''}`}
										/>
									</button>
								{/snippet}
							</Collapsible.Trigger>
							<Collapsible.Content class="grid gap-3 pt-2.5">
								{#if textDetailsOpen}
									<div class="grid grid-cols-2 gap-2">
										<label class="grid gap-1 text-xs">
											<span class="font-medium text-muted-foreground">
												{m.common_line_height()}
											</span>
											<Input
												size="xs"
												type="number"
												min="0.5"
												max="4"
												step="0.05"
												class="tabular-nums"
												value={layer.text.line_height}
												disabled={!editor.canEdit || layerLocked}
												oninput={(event) =>
													updateText(
														{ line_height: numberValue(event, layer.text!.line_height) },
														'line-height'
													)}
											/>
										</label>
										<label class="grid gap-1 text-xs">
											<span class="font-medium text-muted-foreground">
												{m.common_letter_spacing()}
											</span>
											<Input
												size="xs"
												type="number"
												min="-20"
												max="100"
												step="0.1"
												class="tabular-nums"
												value={layer.text.letter_spacing}
												disabled={!editor.canEdit || layerLocked}
												oninput={(event) =>
													updateText(
														{ letter_spacing: numberValue(event, layer.text!.letter_spacing) },
														'letter-spacing'
													)}
											/>
										</label>
									</div>
									<label class="grid gap-1 text-xs">
										<span class="font-medium text-muted-foreground">
											{m.image_editor_text_curve()}
										</span>
										<AppSelect
											size="xs"
											value={layer.text.curve?.type ?? 'none'}
											ariaLabel={m.image_editor_text_curve()}
											disabled={!editor.canEdit || layerLocked}
											onValueChange={(value) => setTextCurveType(value as ImageEditorTextCurveType)}
											options={[
												{ value: 'none', label: m.image_editor_curve_none() },
												{ value: 'arc_up', label: m.image_editor_curve_arc_up() },
												{ value: 'arc_down', label: m.image_editor_curve_arc_down() },
												{ value: 'wave', label: m.image_editor_curve_wave() },
												{ value: 'circle', label: m.common_circle() },
												{ value: 'ellipse', label: m.common_ellipse() }
											]}
											class="w-full"
										/>
									</label>
									{#if layer.text.curve && layer.text.curve.type !== 'none'}
										{#if ['arc_up', 'arc_down', 'wave'].includes(layer.text.curve.type)}
											<SliderRow
												label={m.image_editor_curve_strength()}
												value={layer.text.curve.strength * 100}
												min={5}
												max={100}
												step={1}
												precision={0}
												disabled={!editor.canEdit || layerLocked}
												onValueChange={updateCurveStrength}
												onValueCommit={updateCurveStrength}
											/>
										{/if}
										<SliderRow
											label={m.image_editor_curve_offset()}
											value={layer.text.curve.offset * 100}
											min={-100}
											max={100}
											step={1}
											precision={0}
											disabled={!editor.canEdit || layerLocked}
											onValueChange={updateCurveOffset}
											onValueCommit={updateCurveOffset}
										/>
										<Button
											variant={layer.text.curve.reverse ? 'secondary' : 'outline'}
											size="xs"
											aria-pressed={Boolean(layer.text.curve.reverse)}
											disabled={!editor.canEdit || layerLocked}
											onclick={() =>
												updateText({
													curve: { ...layer.text!.curve!, reverse: !layer.text!.curve!.reverse }
												})}
										>
											{m.common_reverse_path()}
										</Button>
									{/if}
									<div class="grid gap-1 text-xs">
										<div class="flex min-h-6 items-center justify-between gap-2">
											<span class="font-medium text-muted-foreground">{m.common_stroke()}</span>
											{#if layer.text.stroke_width > 0}
												{@render clearButton(m.image_editor_no_stroke(), () =>
													updateText({ stroke_width: 0, stroke_color: undefined })
												)}
											{/if}
										</div>
										<div class="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
											<ColorPicker
												size="xs"
												label={m.common_stroke()}
												value={layer.text.stroke_color?.slice(0, 7) || '#000000'}
												disabled={!editor.canEdit || layerLocked}
												{brandColors}
												recentColors={editor.recentColors}
												onChange={(value) =>
													updateText(
														{
															stroke_color: value,
															// A stroke without width is invisible, so picking a color gives it one.
															stroke_width: layer.text!.stroke_width || defaultTextStrokeWidth()
														},
														'text-stroke'
													)}
												onCommit={(value) => editor.rememberColor(value)}
											/>
											<Input
												size="xs"
												type="number"
												min="0"
												max="32"
												step="0.5"
												aria-label={m.common_stroke_width()}
												class="tabular-nums"
												value={layer.text.stroke_width}
												disabled={!editor.canEdit || layerLocked}
												oninput={(event) => {
													const stroke_width = Math.max(
														0,
														numberValue(event, layer.text!.stroke_width)
													);
													updateText(
														{ stroke_width, stroke_color: layer.text!.stroke_color ?? '#000000' },
														'text-stroke'
													);
												}}
											/>
										</div>
									</div>
									<div class="grid gap-1 text-xs">
										<div class="flex min-h-6 items-center justify-between gap-2">
											<span class="font-medium text-muted-foreground">
												{m.image_editor_highlight()}
											</span>
											{#if layer.text.highlight_color}
												{@render clearButton(m.common_remove(), () =>
													updateText({ highlight_color: undefined })
												)}
											{/if}
										</div>
										<ColorPicker
											size="xs"
											label={m.image_editor_highlight()}
											value={layer.text.highlight_color?.slice(0, 7) || '#ffffff'}
											disabled={!editor.canEdit || layerLocked}
											{brandColors}
											recentColors={editor.recentColors}
											onChange={(value) => updateText({ highlight_color: value }, 'text-highlight')}
											onCommit={(value) => editor.rememberColor(value)}
										/>
									</div>
									<label class="grid gap-1 text-xs">
										<span class="font-medium text-muted-foreground">
											{m.image_editor_text_wrapping()}
										</span>
										<AppSelect
											size="xs"
											value={layer.text.wrap ?? 'word'}
											ariaLabel={m.image_editor_text_wrapping()}
											disabled={!editor.canEdit || layerLocked}
											onValueChange={(value) => updateText({ wrap: value as 'word' | 'character' })}
											options={[
												{ value: 'word', label: m.image_editor_wrap_words() },
												{ value: 'character', label: m.image_editor_wrap_characters() }
											]}
											class="w-full"
										/>
									</label>
								{/if}
							</Collapsible.Content>
						</Collapsible.Root>
					</TextContentProperties>
				{/if}
				{#if singleType && layer.type === 'shape' && layer.shape}
					<section class="space-y-3">
						<label class="grid gap-1 text-xs">
							<span class="font-medium text-muted-foreground">{m.image_editor_shape_kind()}</span>
							<AppSelect
								size="xs"
								value={layer.shape.kind}
								ariaLabel={m.image_editor_shape_kind()}
								disabled={!editor.canEdit || layerLocked}
								onValueChange={(value) =>
									editor.updateLayer(layer.id, {
										shape: {
											...layer.shape!,
											kind: value as 'rectangle' | 'rounded_rectangle' | 'ellipse' | 'line',
											radius:
												value === 'rounded_rectangle'
													? Math.max(24, layer.shape!.radius)
													: layer.shape!.radius
										}
									})}
								options={[
									{ value: 'rectangle', label: m.common_rectangle() },
									{
										value: 'rounded_rectangle',
										label: m.image_editor_rounded_rectangle()
									},
									{ value: 'ellipse', label: m.common_ellipse() },
									{ value: 'line', label: m.image_editor_line() }
								]}
								class="w-full"
							/>
						</label>
						<div class="grid gap-1 text-xs">
							<div class="flex items-center justify-between gap-2">
								<span class="font-medium text-muted-foreground">{m.image_editor_fill()}</span>
								<Button
									variant="ghost"
									size="xs"
									class="h-6 border px-2 text-xs {layer.shape.fill === '#00000000'
										? 'border-primary/40 bg-primary/15 font-medium text-foreground'
										: 'border-border text-muted-foreground'}"
									aria-pressed={layer.shape.fill === '#00000000'}
									disabled={!editor.canEdit || layerLocked || layer.shape.kind === 'line'}
									onclick={() =>
										editor.updateLayer(layer.id, {
											shape: {
												...layer.shape!,
												fill: layer.shape!.fill === '#00000000' ? '#ffffff' : '#00000000'
											}
										})}
								>
									{m.image_editor_no_fill()}
								</Button>
							</div>
							<ColorPicker
								size="xs"
								label={m.image_editor_fill()}
								value={layer.shape.fill}
								disabled={!editor.canEdit || layerLocked}
								{brandColors}
								recentColors={editor.recentColors}
								onChange={(value) =>
									editor.updateLayer(
										layer.id,
										{ shape: { ...layer.shape!, fill: value } },
										`shape-fill:${layer.id}`
									)}
								onCommit={(value) => editor.rememberColor(value)}
							/>
						</div>
						<div class="grid gap-1 text-xs">
							<div class="flex items-center justify-between gap-2">
								<span class="font-medium text-muted-foreground">{m.common_stroke()}</span>
								<Button
									variant="ghost"
									size="xs"
									class="h-6 border px-2 text-xs {layer.shape.stroke_width === 0
										? 'border-primary/40 bg-primary/15 font-medium text-foreground'
										: 'border-border text-muted-foreground'}"
									aria-pressed={layer.shape.stroke_width === 0}
									disabled={!editor.canEdit || layerLocked}
									onclick={() =>
										editor.updateLayer(layer.id, {
											shape: {
												...layer.shape!,
												stroke_width: layer.shape!.stroke_width === 0 ? 2 : 0
											}
										})}
								>
									{m.image_editor_no_stroke()}
								</Button>
							</div>
							<div class="grid grid-cols-[minmax(0,1fr)_5.5rem] items-end gap-2">
								<ColorPicker
									size="xs"
									label={m.common_stroke()}
									value={layer.shape.stroke}
									disabled={!editor.canEdit || layerLocked}
									{brandColors}
									recentColors={editor.recentColors}
									onChange={(value) =>
										editor.updateLayer(
											layer.id,
											{
												shape: {
													...layer.shape!,
													stroke: value,
													// A stroke without width is invisible, so picking a color gives it one.
													stroke_width: layer.shape!.stroke_width || 2
												}
											},
											`shape-stroke:${layer.id}`
										)}
									onCommit={(value) => editor.rememberColor(value)}
								/>
								<Input
									size="xs"
									type="number"
									min="0"
									max="64"
									aria-label={m.common_stroke_width()}
									class="tabular-nums"
									value={layer.shape.stroke_width}
									disabled={!editor.canEdit || layerLocked}
									oninput={(event) =>
										editor.updateLayer(
											layer.id,
											{
												shape: {
													...layer.shape!,
													stroke_width: Math.max(0, numberValue(event, layer.shape!.stroke_width))
												}
											},
											`shape-stroke:${layer.id}`
										)}
								/>
							</div>
						</div>
						<label class="grid gap-1 text-xs">
							<span class="font-medium text-muted-foreground">{m.common_corner_radius()}</span>
							<Input
								size="xs"
								type="number"
								min="0"
								class="tabular-nums"
								value={layer.shape.radius}
								disabled={!editor.canEdit ||
									layerLocked ||
									!['rectangle', 'rounded_rectangle'].includes(layer.shape.kind)}
								oninput={(event) =>
									editor.updateLayer(
										layer.id,
										{
											shape: {
												...layer.shape!,
												kind:
													numberValue(event, layer.shape!.radius) > 0
														? 'rounded_rectangle'
														: 'rectangle',
												radius: Math.max(0, numberValue(event, layer.shape!.radius))
											}
										},
										`shape-radius:${layer.id}`
									)}
							/>
						</label>
					</section>
				{/if}

				{#if singleType && layer.type === 'image' && layer.image}
					<section class="space-y-3">
						<h3 class="text-xs font-semibold text-foreground">
							{m.common_image()}
						</h3>
						<label class="grid gap-1 text-xs">
							<span class="font-medium text-muted-foreground">{m.image_editor_fit()}</span>
							<AppSelect
								size="xs"
								value={layer.image.fit}
								ariaLabel={m.image_editor_fit()}
								disabled={!editor.canEdit || layerLocked}
								onValueChange={(value) =>
									editor.updateLayer(layer.id, {
										image: {
											...layer.image!,
											fit: value as 'cover' | 'contain' | 'stretch'
										}
									})}
								options={[
									{ value: 'cover', label: m.image_editor_cover() },
									{ value: 'contain', label: m.image_editor_contain() },
									{ value: 'stretch', label: m.image_editor_stretch() }
								]}
								class="w-full"
							/>
						</label>
						<Button
							variant="outline"
							size="sm"
							class="w-full [@media(pointer:coarse)]:min-h-11"
							disabled={!editor.canEdit || layerLocked}
							onclick={() => editor.fillPageWithSelectedImages()}
						>
							<ProtectedIcon icon="editor-fill" />{m.image_editor_fill_page()}
						</Button>
						<Collapsible.Root bind:open={cropOpen} class="rounded-md border">
							<div class="flex min-h-7 items-center gap-1 px-1">
								<Collapsible.Trigger>
									{#snippet child({ props })}
										<button
											{...props}
											type="button"
											class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded px-1.5 text-start text-xs font-medium hover:bg-muted"
										>
											<ProtectedIcon icon="editor-crop" class="size-3.5" />
											<span class="min-w-0 flex-1">{m.image_editor_crop()}</span>
											<span class="shrink-0 font-normal text-muted-foreground tabular-nums">
												{Math.round(cropValue('width') * 100)}% ×
												{Math.round(cropValue('height') * 100)}%
											</span>
											<ThemeIcon
												role="chevron-down"
												class="size-3.5 transition-transform data-[open=true]:rotate-180"
												data-open={cropOpen}
											/>
										</button>
									{/snippet}
								</Collapsible.Trigger>
								<Button
									variant="ghost"
									size="xs"
									onclick={() => (editor.activeTool = 'crop')}
									disabled={!editor.canEdit || layerLocked}
								>
									{m.common_edit()}
								</Button>
								<Button
									variant="ghost"
									size="xs"
									onclick={() =>
										editor.updateLayer(layer.id, {
											image: {
												...layer.image!,
												crop: { x: 0, y: 0, width: 1, height: 1 }
											}
										})}
								>
									{m.common_reset()}
								</Button>
							</div>
							<Collapsible.Content class="border-t p-2">
								{#if cropOpen}
									<div class="grid grid-cols-2 gap-2">
										{#each [['X', 'x'], ['Y', 'y'], ['W', 'width'], ['H', 'height']] as [label, key] (key)}
											<label class="grid grid-cols-[1.25rem_1fr] items-center gap-1 text-xs">
												<span class="text-muted-foreground">{label}</span>
												<Input
													size="xs"
													type="number"
													min="0"
													max="100"
													step="1"
													value={Math.round(cropValue(key as 'x' | 'y' | 'width' | 'height') * 100)}
													disabled={!editor.canEdit || layerLocked}
													oninput={(event) =>
														updateCrop(
															key as 'x' | 'y' | 'width' | 'height',
															event,
															cropValue(key as 'x' | 'y' | 'width' | 'height')
														)}
												/>
											</label>
										{/each}
									</div>
								{/if}
							</Collapsible.Content>
						</Collapsible.Root>
						{#if layer.erase_mask}
							<Button
								variant="outline"
								size="sm"
								class="w-full"
								disabled={!editor.canEdit || layerLocked}
								onclick={() => editor.restoreImageEraseMask(layer.id)}
							>
								{m.image_editor_restore_erased_image()}
							</Button>
						{/if}
						<div class="space-y-2">
							<span class="text-xs font-medium">{m.image_editor_quick_looks()}</span>
							<div class="grid grid-cols-3 gap-1">
								{#each EDITOR_COLOR_GRADE_PRESETS as look (look.id)}
									<Button
										variant={lookIsActive(look.adjustments) ? 'secondary' : 'outline'}
										size="xs"
										aria-pressed={lookIsActive(look.adjustments)}
										onclick={() => applyLook(look.adjustments)}
									>
										{editorColorGradePresetLabel(look.id)}
									</Button>
								{/each}
							</div>
						</div>
						<Collapsible.Root bind:open={adjustmentsOpen} class="rounded-md border">
							<div class="flex min-h-7 items-center gap-1 px-1">
								<Collapsible.Trigger>
									{#snippet child({ props })}
										<button
											{...props}
											type="button"
											class="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded px-1.5 text-start text-xs font-medium hover:bg-muted"
										>
											<span class="min-w-0 flex-1">{m.image_editor_adjustments()}</span>
											<ThemeIcon
												role="chevron-down"
												class={`size-3.5 transition-transform ${adjustmentsOpen ? 'rotate-180' : ''}`}
											/>
										</button>
									{/snippet}
								</Collapsible.Trigger>
								<Button
									variant="ghost"
									size="xs"
									onclick={() =>
										editor.updateLayer(layer.id, {
											image: {
												...layer.image!,
												adjustments: defaultImageAdjustments()
											}
										})}
								>
									{m.common_reset_all()}
								</Button>
							</div>
							<Collapsible.Content class="space-y-3 border-t p-2">
								{#if adjustmentsOpen}
									{#each adjustmentGroups as group (group.label)}
										<div class="space-y-3 not-first:border-t not-first:pt-3">
											<h4 class="text-xs font-medium">{group.label}</h4>
											{#each group.controls as [label, key, min, max] (key)}
												<SliderRow
													{label}
													value={layer.image.adjustments[key] * 100}
													min={min * 100}
													max={max * 100}
													step={1}
													precision={0}
													disabled={!editor.canEdit || layerLocked}
													onbegin={() => editor.beginImageAdjustmentGesture([layer.id], key)}
													onValueChange={(value) => previewAdjustment(key, value / 100)}
													onValueCommit={(value) => commitAdjustment(key, value / 100)}
													onValueCancel={() => editor.cancelImageAdjustmentGesture()}
												/>
											{/each}
										</div>
									{/each}
								{/if}
							</Collapsible.Content>
						</Collapsible.Root>
					</section>
					{#if onAIEdit && !layer.image.animation}
						<Button
							variant="outline"
							class="w-full [@media(pointer:coarse)]:min-h-11"
							disabled={!editor.canEdit || layerLocked || editor.selectedLayers.length !== 1}
							onclick={onAIEdit}
						>
							<ThemeIcon role="image-add" />{m.image_ai_edit()}
						</Button>
					{/if}
				{/if}
				<Collapsible.Root bind:open={transformOpen} class="border-t pt-2.5">
					<Collapsible.Trigger>
						{#snippet child({ props })}
							<button
								{...props}
								type="button"
								class="-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 text-start text-xs font-semibold hover:bg-muted"
							>
								<span class="min-w-0 flex-1">{m.video_editor_canvas_tool_transform()}</span>
								{#if selectedTransform}
									<span class="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">
										{Math.round(selectedTransform.width)}×{Math.round(selectedTransform.height)}
									</span>
								{/if}
								<ThemeIcon
									role="chevron-down"
									class={`size-3.5 text-muted-foreground transition-transform ${transformOpen ? 'rotate-180' : ''}`}
								/>
							</button>
						{/snippet}
					</Collapsible.Trigger>
					<Collapsible.Content class="space-y-2.5 pt-2.5">
						{#if transformOpen}
							<div class="grid grid-cols-2 gap-2">
								{#each [['X', 'x'], ['Y', 'y'], ['W', 'width'], ['H', 'height']] as [label, key] (key)}
									<label class="grid grid-cols-[1.25rem_1fr] items-center gap-1">
										<span class="text-xs font-medium text-muted-foreground">{label}</span>
										<Input
											size="xs"
											type="number"
											class="tabular-nums"
											min={key === 'width' || key === 'height' ? 1 : undefined}
											value={Math.round(
												selectedTransform?.[key as 'x' | 'y' | 'width' | 'height'] ?? 0
											)}
											disabled={!editor.canEdit || selectionLocked}
											oninput={(event) =>
												updateNumericTransform(key as 'x' | 'y' | 'width' | 'height', event)}
										/>
									</label>
								{/each}
							</div>
							<Button
								variant={aspectLocked ? 'secondary' : 'ghost'}
								size="xs"
								aria-pressed={aspectLocked}
								onclick={() => (aspectLocked = !aspectLocked)}
							>
								{#if aspectLocked}<ThemeIcon role="link" />{:else}<ThemeIcon role="unlink" />{/if}
								{m.common_lock_aspect_ratio()}
							</Button>
							<div class="flex items-center gap-1">
								<div class="min-w-0 flex-1">
									<SliderRow
										label={m.common_rotation()}
										value={selectedTransform?.rotation ?? 0}
										min={-180}
										max={180}
										step={1}
										precision={0}
										disabled={!editor.canEdit || selectionLocked}
										onValueChange={(rotation) => updateSelectedTransform('rotation', rotation)}
										onValueCommit={(rotation) => updateSelectedTransform('rotation', rotation)}
									/>
								</div>
								<Button
									variant="ghost"
									size="icon-xs"
									onclick={() => updateSelectedTransform('rotation', 0)}
									disabled={!editor.canEdit || selectionLocked}
									aria-label={m.common_reset_rotation()}
								>
									<ProtectedIcon icon="editor-rotate-left" />
								</Button>
							</div>
							<div class="grid grid-cols-2 gap-2">
								<Button
									variant={selectedTransform?.flip_x ? 'secondary' : 'outline'}
									size="sm"
									onclick={() =>
										updateSelectedTransform('flip_x', !(selectedTransform?.flip_x ?? false))}
								>
									<ProtectedIcon icon="editor-flip-horizontal" />
									{m.common_flip_x()}
								</Button>
								<Button
									variant={selectedTransform?.flip_y ? 'secondary' : 'outline'}
									size="sm"
									onclick={() =>
										updateSelectedTransform('flip_y', !(selectedTransform?.flip_y ?? false))}
								>
									<ProtectedIcon icon="editor-flip-vertical" />
									{m.common_flip_y()}
								</Button>
							</div>
							<SliderRow
								label={mixedOpacity.mixed
									? m.image_editor_opacity_mixed()
									: m.image_editor_opacity({ value: Math.round(layer.opacity * 100) })}
								value={layer.opacity * 100}
								min={0}
								max={100}
								step={1}
								precision={0}
								disabled={!editor.canEdit || selectionLocked}
								onValueChange={updateSelectedOpacityPercent}
								onValueCommit={updateSelectedOpacityPercent}
							/>
						{/if}
					</Collapsible.Content>
				</Collapsible.Root>
				<Collapsible.Root bind:open={layerActionsOpen} class="border-t pt-2.5">
					<Collapsible.Trigger>
						{#snippet child({ props })}
							<button
								{...props}
								type="button"
								class="-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 text-start text-xs font-semibold hover:bg-muted"
							>
								<span class="min-w-0 flex-1">{m.image_editor_layer()}</span>
								<span class="max-w-32 truncate text-xs font-normal text-muted-foreground">
									{layer.name}
								</span>
								<ThemeIcon
									role="chevron-down"
									class={`size-3.5 text-muted-foreground transition-transform ${layerActionsOpen ? 'rotate-180' : ''}`}
								/>
							</button>
						{/snippet}
					</Collapsible.Trigger>
					<Collapsible.Content class="space-y-2.5 pt-2.5">
						{#if layerActionsOpen}
							<label for="layer-name" class="block text-xs font-medium text-muted-foreground">
								{m.image_editor_layer_name()}
							</label>
							<Input
								size="xs"
								id="layer-name"
								value={layer.name}
								disabled={!editor.canEdit}
								oninput={(event) => {
									const name = event.currentTarget.value;
									if (name.trim()) editor.updateLayer(layer.id, { name }, `layer-name:${layer.id}`);
								}}
								onblur={(event) => {
									const name = event.currentTarget.value.trim();
									if (!name) event.currentTarget.value = layer.name;
									else if (name !== layer.name)
										editor.updateLayer(layer.id, { name }, `layer-name:${layer.id}`);
								}}
								onkeydown={(event) => {
									if (event.key === 'Enter') event.currentTarget.blur();
								}}
							/>
							<div class="grid grid-cols-4 gap-1">
								<Button
									variant="outline"
									size="icon-sm"
									onclick={() => editor.reorderLayer(layer.id, 'front')}
									aria-label={m.image_editor_bring_front()}
								>
									<ProtectedIcon icon="editor-arrange-front" />
								</Button>
								<Button
									variant="outline"
									size="icon-sm"
									onclick={() => editor.reorderLayer(layer.id, 'back')}
									aria-label={m.image_editor_send_back()}
								>
									<ProtectedIcon icon="editor-arrange-back" />
								</Button>
								<Button
									variant="outline"
									size="icon-sm"
									onclick={() => editor.duplicateSelected()}
									aria-label={m.common_duplicate()}
								>
									<ThemeIcon role="copy" />
								</Button>
								<Button
									variant="destructive"
									size="icon-sm"
									disabled={selectionLocked}
									onclick={() => editor.deleteSelected()}
									aria-label={m.image_editor_delete_layer()}
								>
									<ThemeIcon role="delete" />
								</Button>
							</div>
						{/if}
					</Collapsible.Content>
				</Collapsible.Root>

				{#if layer.type !== 'group'}
					{#key layer.id}<LayerEffectsPanel {layer} />{/key}
				{/if}
				{#if singleType && layer.image}
					<LensEffectProperties {layer} />
					{#if !layer.image.animation}
						{#key layer.id}<AnimationProperties {layer} />{/key}
					{/if}
				{/if}
			</div>
		{/if}
	</div>
</div>

<style>
	@layer base {
		.image-editor-properties-scroll :global(.grid > *),
		.image-editor-properties-scroll :global(.flex > *) {
			min-width: 0;
		}
	}
</style>
