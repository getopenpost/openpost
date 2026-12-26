<script lang="ts">
	import { onDestroy } from 'svelte';
	import LayerEffectPresets from './layer-effect-presets.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Collapsible from '@openpost/ui/components/collapsible';
	import AppSelect from '#lib/components/app-select.svelte';
	import {
		HintButton,
		Knob,
		EditorSlider as Slider
	} from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		defaultLayerEffects,
		defaultLayerMask,
		imageEditorMaskRadiusLimit,
		DEFAULT_SHADOW_EFFECT,
		DEFAULT_STROKE_EFFECT
	} from '../effects';
	import { useImageEditor } from '../editor.svelte';
	import type {
		ImageEditorBlendMode,
		ImageEditorLayer,
		ImageEditorLayerEffects,
		ImageEditorLayerMask,
		ImageEditorLayerStrokeEffect,
		ImageEditorShadowEffect
	} from '../types';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import IconTooltip from './icon-tooltip.svelte';

	let { layer }: { layer: ImageEditorLayer } = $props();
	const editor = useImageEditor();
	let layerLocked = $derived(editor.isLayerLocked(layer.id));
	let brandColors = $derived(editor.brandKit?.colors ?? []);
	let canMask = $derived(
		(layer.type === 'image' || layer.type === 'shape') && layer.shape?.kind !== 'line'
	);
	let canUseInnerShadow = $derived(canMask);
	let canUseStroke = $derived(layer.type !== 'group' && layer.shape?.kind !== 'line');
	let effectsOpen = $state(false);
	let activeEffectCount = $derived(
		Number(currentEffects().blend_mode !== 'normal') +
			Number(Boolean(currentEffects().stroke)) +
			Number(Boolean(currentEffects().drop_shadow)) +
			Number(Boolean(currentEffects().inner_shadow)) +
			Number(Boolean(layer.mask))
	);

	type ShadowKind = 'drop_shadow' | 'inner_shadow';

	onDestroy(() => {
		editor.commitLayerEffectsGesture();
	});

	function currentEffects(): ImageEditorLayerEffects {
		return layer.effects ?? defaultLayerEffects();
	}

	function updateEffects(effects: ImageEditorLayerEffects, coalesceKey?: string): void {
		editor.updateLayer(layer.id, { effects }, coalesceKey);
	}

	function previewEffects(effects: ImageEditorLayerEffects): void {
		editor.previewLayerEffects(layer.id, { effects });
	}

	function commitEffects(effects: ImageEditorLayerEffects): void {
		editor.previewLayerEffects(layer.id, { effects });
		editor.commitLayerEffectsGesture();
	}

	function setBlendMode(blend_mode: ImageEditorBlendMode): void {
		updateEffects({ ...currentEffects(), blend_mode });
	}

	function shadowFor(kind: ShadowKind): ImageEditorShadowEffect | undefined {
		return currentEffects()[kind];
	}

	function toggleShadow(kind: ShadowKind): void {
		const effects = currentEffects();
		if (effects[kind]) {
			const next = { ...effects };
			delete next[kind];
			updateEffects(next);
			return;
		}
		updateEffects({ ...effects, [kind]: { ...DEFAULT_SHADOW_EFFECT } });
	}

	function nextShadowEffects(
		kind: ShadowKind,
		updates: Partial<ImageEditorShadowEffect>
	): ImageEditorLayerEffects {
		return {
			...currentEffects(),
			[kind]: { ...(shadowFor(kind) ?? DEFAULT_SHADOW_EFFECT), ...updates }
		};
	}

	function updateShadow(
		kind: ShadowKind,
		updates: Partial<ImageEditorShadowEffect>,
		coalesceKey?: string
	): void {
		updateEffects(nextShadowEffects(kind, updates), coalesceKey);
	}

	function previewShadow(kind: ShadowKind, updates: Partial<ImageEditorShadowEffect>): void {
		previewEffects(nextShadowEffects(kind, updates));
	}

	function commitShadow(kind: ShadowKind, updates: Partial<ImageEditorShadowEffect>): void {
		commitEffects(nextShadowEffects(kind, updates));
	}

	function toggleStroke(): void {
		const effects = currentEffects();
		if (effects.stroke) {
			const next = { ...effects };
			delete next.stroke;
			updateEffects(next);
			return;
		}
		updateEffects({
			...effects,
			stroke: {
				...DEFAULT_STROKE_EFFECT,
				position: layer.type === 'image' ? 'outside' : DEFAULT_STROKE_EFFECT.position
			}
		});
	}

	function nextStrokeEffects(
		updates: Partial<ImageEditorLayerStrokeEffect>
	): ImageEditorLayerEffects {
		return {
			...currentEffects(),
			stroke: { ...(currentEffects().stroke ?? DEFAULT_STROKE_EFFECT), ...updates }
		};
	}

	function updateStroke(
		updates: Partial<ImageEditorLayerStrokeEffect>,
		coalesceKey?: string
	): void {
		updateEffects(nextStrokeEffects(updates), coalesceKey);
	}

	function applyDropShadowPreset(preset: 'soft' | 'lift' | 'glow'): void {
		const accent = editor.brandKit?.colors[0]?.value ?? '#f97316';
		const effect: ImageEditorShadowEffect =
			preset === 'soft'
				? { color: '#000000', opacity: 0.24, blur: 32, angle: 45, distance: 10 }
				: preset === 'lift'
					? { color: '#000000', opacity: 0.34, blur: 18, angle: 90, distance: 14 }
					: { color: accent, opacity: 0.48, blur: 30, angle: 0, distance: 0 };
		updateShadow('drop_shadow', effect);
	}

	function setMask(value: string): void {
		if (value === 'none') {
			editor.updateLayer(layer.id, { mask: undefined });
			return;
		}
		if (
			value !== 'rectangle' &&
			value !== 'rounded_rectangle' &&
			value !== 'circle' &&
			value !== 'ellipse' &&
			value !== 'diamond'
		) {
			return;
		}
		const current = layer.mask ?? defaultLayerMask();
		editor.updateLayer(layer.id, {
			mask: { ...current, shape: value }
		});
	}

	function previewMask(updates: Partial<ImageEditorLayerMask>): void {
		editor.previewLayerEffects(layer.id, {
			mask: { ...(layer.mask ?? defaultLayerMask()), ...updates }
		});
	}

	function commitMask(updates: Partial<ImageEditorLayerMask>): void {
		previewMask(updates);
		editor.commitLayerEffectsGesture();
	}

	function blendLabel(mode: ImageEditorBlendMode): string {
		if (mode === 'multiply') return m.common_multiply();
		if (mode === 'screen') return m.image_editor_blend_screen();
		if (mode === 'overlay') return m.image_editor_blend_overlay();
		if (mode === 'darken') return m.image_editor_blend_darken();
		if (mode === 'lighten') return m.image_editor_blend_lighten();
		if (mode === 'soft_light') return m.image_editor_blend_soft_light();
		return m.image_editor_blend_normal();
	}

	function blendHint(mode: ImageEditorBlendMode): string {
		if (mode === 'multiply') return m.image_editor_blend_multiply_hint();
		if (mode === 'screen') return m.image_editor_blend_screen_hint();
		if (mode === 'overlay') return m.image_editor_blend_overlay_hint();
		if (mode === 'darken') return m.image_editor_blend_darken_hint();
		if (mode === 'lighten') return m.image_editor_blend_lighten_hint();
		if (mode === 'soft_light') return m.image_editor_blend_soft_light_hint();
		return '';
	}

	const blendModes: ImageEditorBlendMode[] = [
		'normal',
		'multiply',
		'screen',
		'overlay',
		'darken',
		'lighten',
		'soft_light'
	];
</script>

<svelte:window onblur={() => editor.commitLayerEffectsGesture()} />
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) editor.commitLayerEffectsGesture();
	}}
/>

{#snippet shadowEditor(kind: ShadowKind, label: string)}
	{@const shadow = shadowFor(kind)}
	{@const actionLabel = shadow
		? kind === 'drop_shadow'
			? m.image_editor_remove_drop_shadow()
			: m.image_editor_remove_inner_shadow()
		: kind === 'drop_shadow'
			? m.image_editor_add_drop_shadow()
			: m.image_editor_add_inner_shadow()}
	<div class="rounded-md border">
		<div class="flex min-h-8 items-center gap-2 px-2">
			<span class="min-w-0 flex-1 text-xs font-medium">{label}</span>
			<IconTooltip label={actionLabel}>
				{#snippet trigger(props)}
					<Button
						{...props}
						variant={shadow ? 'secondary' : 'ghost'}
						size="icon-xs"
						disabled={!editor.canEdit || layerLocked}
						onclick={() => toggleShadow(kind)}
						aria-label={actionLabel}
					>
						<ThemeIcon role={shadow ? 'remove' : 'add'} />
					</Button>
				{/snippet}
			</IconTooltip>
		</div>
		{#if shadow}
			<div class="space-y-3 border-t p-2">
				{#if kind === 'drop_shadow'}
					<div class="grid grid-cols-3 gap-1">
						<Button variant="outline" size="xs" onclick={() => applyDropShadowPreset('soft')}>
							{m.image_editor_shadow_soft()}
						</Button>
						<Button variant="outline" size="xs" onclick={() => applyDropShadowPreset('lift')}>
							{m.image_editor_shadow_lift()}
						</Button>
						<Button variant="outline" size="xs" onclick={() => applyDropShadowPreset('glow')}>
							{m.common_glow()}
						</Button>
					</div>
				{/if}
				<label class="grid gap-1 text-xs">
					<span>{m.common_shadow_color()}</span>
					<ColorPicker
						size="xs"
						label={m.common_shadow_color()}
						value={shadow.color}
						disabled={!editor.canEdit || layerLocked}
						{brandColors}
						recentColors={editor.recentColors}
						onChange={(color) => updateShadow(kind, { color }, `${kind}-color:${layer.id}`)}
						onCommit={(color) => editor.rememberColor(color)}
					/>
				</label>
				<div class="grid gap-1 text-xs">
					<span>{m.image_editor_shadow_opacity({ value: Math.round(shadow.opacity * 100) })}</span>
					<Slider
						label={m.image_editor_shadow_opacity({ value: Math.round(shadow.opacity * 100) })}
						value={shadow.opacity}
						min={0}
						max={1}
						step={0.01}
						disabled={!editor.canEdit || layerLocked}
						onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
						oninput={(opacity) => previewShadow(kind, { opacity })}
						oncommit={(opacity) => commitShadow(kind, { opacity })}
						oncancel={() => editor.cancelLayerEffectsGesture()}
					/>
				</div>
				<div class="grid grid-cols-2 gap-3">
					<div class="grid gap-1 text-xs">
						<span>{m.common_shadow_blur()} · {Math.round(shadow.blur)}</span>
						<Slider
							label={m.common_shadow_blur()}
							value={shadow.blur}
							min={0}
							max={100}
							step={1}
							disabled={!editor.canEdit || layerLocked}
							onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
							oninput={(blur) => previewShadow(kind, { blur })}
							oncommit={(blur) => commitShadow(kind, { blur })}
							oncancel={() => editor.cancelLayerEffectsGesture()}
						/>
					</div>
					<div class="grid gap-1 text-xs">
						<span>{m.common_distance()} · {Math.round(shadow.distance)}</span>
						<Slider
							label={m.common_distance()}
							value={shadow.distance}
							min={0}
							max={200}
							step={1}
							disabled={!editor.canEdit || layerLocked}
							onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
							oninput={(distance) => previewShadow(kind, { distance })}
							oncommit={(distance) => commitShadow(kind, { distance })}
							oncancel={() => editor.cancelLayerEffectsGesture()}
						/>
					</div>
				</div>
				<div class="flex items-center gap-2">
					<Knob
						ariaLabel={m.image_editor_shadow_angle()}
						value={shadow.angle}
						min={-180}
						max={180}
						step={1}
						size={28}
						disabled={!editor.canEdit || layerLocked}
						onValueChange={(angle) => updateShadow(kind, { angle }, `${kind}-angle:${layer.id}`)}
					/>
					<span class="text-xs tabular-nums"
						>{m.image_editor_shadow_angle()} · {Math.round(shadow.angle)}°</span
					>
				</div>
			</div>
		{/if}
	</div>
{/snippet}

<Collapsible.Root bind:open={effectsOpen} class="border-t pt-2.5">
	<Collapsible.Trigger>
		{#snippet child({ props })}
			<button
				{...props}
				type="button"
				class="-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 text-start text-xs font-semibold hover:bg-muted"
			>
				<span class="min-w-0 flex-1">{m.common_effects()}</span>
				{#if activeEffectCount > 0}
					<span class="text-xs font-normal text-muted-foreground tabular-nums">
						{m.image_editor_effects_active({ count: activeEffectCount })}
					</span>
				{/if}
				<ThemeIcon
					role="chevron-down"
					class={`size-3.5 text-muted-foreground transition-transform ${effectsOpen ? 'rotate-180' : ''}`}
				/>
			</button>
		{/snippet}
	</Collapsible.Trigger>
	<Collapsible.Content class="space-y-3 pt-2.5">
		{#if effectsOpen}
			<LayerEffectPresets {layer} {canUseInnerShadow} {canUseStroke} />
			<label class="grid gap-1 text-xs">
				<span class="font-medium text-muted-foreground">{m.common_blend_mode()}</span>
				<AppSelect
					size="xs"
					value={currentEffects().blend_mode}
					ariaLabel={m.common_blend_mode()}
					disabled={!editor.canEdit || layerLocked}
					onValueChange={(value) => setBlendMode(value as ImageEditorBlendMode)}
					options={blendModes.map((mode) => ({
						value: mode,
						label: blendLabel(mode),
						hint: blendHint(mode)
					}))}
					class="w-full"
				/>
			</label>

			{#if canUseStroke}
				{@const stroke = currentEffects().stroke}
				<div class="rounded-md border" data-testid="image-editor-layer-border">
					<div class="flex min-h-8 items-center gap-2 px-2">
						<span class="min-w-0 flex-1 text-xs font-medium">{m.common_border()}</span>
						<Button
							variant={stroke ? 'secondary' : 'ghost'}
							size="icon-xs"
							disabled={!editor.canEdit || layerLocked}
							onclick={toggleStroke}
							aria-label={stroke ? m.image_editor_remove_border() : m.image_editor_add_border()}
						>
							<ThemeIcon role={stroke ? 'remove' : 'add'} />
						</Button>
					</div>
					{#if stroke}
						<div class="space-y-3 border-t p-2">
							<ColorPicker
								size="xs"
								label={m.common_border_color()}
								value={stroke.color}
								disabled={!editor.canEdit || layerLocked}
								{brandColors}
								recentColors={editor.recentColors}
								onChange={(color) => updateStroke({ color }, `stroke-color:${layer.id}`)}
								onCommit={(color) => editor.rememberColor(color)}
							/>
							<label class="grid gap-1 text-xs">
								<span class="inline-flex items-center gap-1 font-medium text-muted-foreground"
									>{m.image_editor_border_position()}
									{#if layer.type === 'image'}
										<HintButton
											label={m.image_editor_border_follows_content()}
											hint={m.image_editor_border_follows_content()}
										/>
									{/if}
								</span>
								<AppSelect
									size="xs"
									value={stroke.position}
									ariaLabel={m.image_editor_border_position()}
									disabled={!editor.canEdit || layerLocked}
									onValueChange={(value) =>
										updateStroke({
											position: value as ImageEditorLayerStrokeEffect['position']
										})}
									options={[
										{ value: 'inside', label: m.image_editor_border_inside() },
										{ value: 'center', label: m.image_editor_border_center() },
										{ value: 'outside', label: m.image_editor_border_outside() }
									]}
									class="w-full"
								/>
							</label>
							<div class="grid gap-1 text-xs">
								<span class="font-medium text-muted-foreground tabular-nums"
									>{m.common_stroke_width()} · {Math.round(stroke.width)}</span
								>
								<Slider
									label={m.common_stroke_width()}
									value={stroke.width}
									min={1}
									max={200}
									step={1}
									disabled={!editor.canEdit || layerLocked}
									onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
									oninput={(width) => previewEffects(nextStrokeEffects({ width }))}
									oncommit={(width) => commitEffects(nextStrokeEffects({ width }))}
									oncancel={() => editor.cancelLayerEffectsGesture()}
								/>
							</div>
							<div class="grid gap-1 text-xs">
								<span>{m.image_editor_opacity({ value: Math.round(stroke.opacity * 100) })}</span>
								<Slider
									label={m.image_editor_opacity({
										value: Math.round(stroke.opacity * 100)
									})}
									value={stroke.opacity}
									min={0}
									max={1}
									step={0.01}
									disabled={!editor.canEdit || layerLocked}
									onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
									oninput={(opacity) => previewEffects(nextStrokeEffects({ opacity }))}
									oncommit={(opacity) => commitEffects(nextStrokeEffects({ opacity }))}
									oncancel={() => editor.cancelLayerEffectsGesture()}
								/>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			{#if canMask}
				<div class="space-y-2">
					<label class="grid gap-1 text-xs">
						<span class="font-medium text-muted-foreground">{m.image_editor_mask()}</span>
						<AppSelect
							size="xs"
							value={layer.mask?.shape ?? 'none'}
							ariaLabel={m.image_editor_mask()}
							disabled={!editor.canEdit || layerLocked}
							onValueChange={setMask}
							options={[
								{ value: 'none', label: m.image_editor_mask_none() },
								{ value: 'rectangle', label: m.common_rectangle() },
								{ value: 'rounded_rectangle', label: m.image_editor_mask_rounded() },
								{ value: 'circle', label: m.common_circle() },
								{ value: 'ellipse', label: m.common_ellipse() },
								{ value: 'diamond', label: m.common_diamond() }
							]}
							class="w-full"
						/>
					</label>
					{#if layer.mask}
						<div class="grid gap-1 text-xs">
							<span>{m.image_editor_mask_inset()} · {Math.round(layer.mask.inset)}</span>
							<Slider
								label={m.image_editor_mask_inset()}
								value={layer.mask.inset}
								min={0}
								max={Math.max(1, Math.min(layer.transform.width, layer.transform.height) / 2 - 1)}
								step={1}
								disabled={!editor.canEdit || layerLocked}
								onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
								oninput={(inset) => previewMask({ inset })}
								oncommit={(inset) => commitMask({ inset })}
								oncancel={() => editor.cancelLayerEffectsGesture()}
							/>
						</div>
						{#if layer.mask.shape === 'rounded_rectangle'}
							<div class="grid gap-1 text-xs">
								<span>{m.image_editor_mask_radius()} · {Math.round(layer.mask.radius)}</span>
								<Slider
									label={m.image_editor_mask_radius()}
									value={layer.mask.radius}
									min={0}
									max={Math.floor(imageEditorMaskRadiusLimit(layer.transform))}
									step={1}
									disabled={!editor.canEdit || layerLocked}
									onbegin={() => editor.beginLayerEffectsGesture(layer.id)}
									oninput={(radius) => previewMask({ radius })}
									oncommit={(radius) => commitMask({ radius })}
									oncancel={() => editor.cancelLayerEffectsGesture()}
								/>
							</div>
						{/if}
					{/if}
				</div>
			{/if}

			{@render shadowEditor('drop_shadow', m.image_editor_drop_shadow())}
			{#if canUseInnerShadow}
				{@render shadowEditor('inner_shadow', m.image_editor_inner_shadow())}
			{/if}
		{/if}
	</Collapsible.Content>
</Collapsible.Root>
