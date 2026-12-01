<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { onDestroy, onMount } from 'svelte';
	import EditorColorWheel from '#lib/components/editor-color-wheel.svelte';
	import { Slider } from '#lib/components/ui/slider/index.ts';
	import { ThemeIcon, ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		hueAmountFromWheelChannels,
		wheelChannelsFromHueAmount,
		type WheelChannels
	} from '#lib/video-editor/effects/wheel-channels.ts';
	import {
		getGpuEffect,
		getGpuEffectDefaultParams
	} from '#lib/video-editor/effects/gpu/registry.ts';
	import { gpuEffectLabel, gpuParamLabel } from '#lib/video-editor/effects/gpu/i18n.ts';
	import type { GpuNumberParamSchema } from '#lib/video-editor/effects/gpu/types.ts';
	import type { GpuEffect } from '#lib/video-editor/effects/types.ts';
	import {
		getGpuEffectKeyframeProperty,
		resolveAnimatedEffectsAt
	} from '#lib/video-editor/effects/effect-keyframes.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import type { ColorPickerKind } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { resolveEditableColorTargetIds } from '#lib/video-editor/effects/color-targets.ts';
	import {
		removeKeyframes,
		setAnimatedGpuEffectParamsOnItems
	} from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { setCurrentFrame } from '#lib/video-editor/timeline/actions/items.ts';
	import type { KeyframeProperty } from '#lib/video-editor/project/types.ts';
	import PropertyKeyControl from './keyframe-editor/property-key-control.svelte';
	import ColorEffectHeader from './color-effect-header.svelte';
	import { ScrubField } from '#lib/components/editor-density/index.ts';
	import { EDITOR_COLOR_WHEELS } from '#lib/editor-color-grade/controls.ts';

	const EFFECT_ID = 'gpu-color-wheels';
	/** The six balance fields always shown, then the rest behind More. */
	const MAIN_PARAMETERS = [
		'temperature',
		'tint',
		'contrast',
		'pivot',
		'saturation',
		'exposure'
	] as const;
	const MORE_PARAMETERS = [
		'midDetail',
		'colorBoost',
		'shadows',
		'highlights',
		'hue',
		'lumMix',
		'blackPoint',
		'whitePoint'
	] as const;
	const MAX_DOCK_WHEEL_SIZE = 168;
	const MIN_DOCK_WHEEL_SIZE = 72;
	/** Header, value row and thumb wheel around each wheel. */
	const DOCK_WHEEL_EXTRAS_PX = 72;
	const defaults = getGpuEffectDefaultParams(EFFECT_ID);
	const definition = getGpuEffect(EFFECT_ID)!;

	const wheelDescriptors = EDITOR_COLOR_WHEELS;
	const channelIndices = [0, 1, 2] as const;
	const channelLabels = [
		m.video_editor_color_channel_red,
		m.video_editor_color_channel_green,
		m.video_editor_color_channel_blue
	] as const;
	const channelNames = ['red', 'green', 'blue'] as const;

	const parameterDisplays = {
		temperature: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '' },
		tint: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '' },
		contrast: { scale: 1, bias: 0, step: 0.01, decimals: 2, suffix: '' },
		pivot: { scale: 1, bias: 0, step: 0.01, decimals: 2, suffix: '' },
		midDetail: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' },
		colorBoost: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' },
		shadows: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' },
		highlights: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' },
		saturation: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' },
		exposure: { scale: 1, bias: 0, step: 0.05, decimals: 2, suffix: 'EV' },
		blackPoint: { scale: 1, bias: 0, step: 0.005, decimals: 3, suffix: '' },
		whitePoint: { scale: 1, bias: 0, step: 0.005, decimals: 3, suffix: '' },
		hue: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '' },
		lumMix: { scale: 1, bias: 0, step: 1, decimals: 0, suffix: '%' }
	} satisfies Record<
		string,
		{ scale: number; bias: number; step: number; decimals: number; suffix: string }
	>;
	const parameterDisplayByName = new Map(Object.entries(parameterDisplays));
	const parameterAccents = {
		temperature: 'neutral',
		contrast: 'neutral',
		pivot: 'neutral',
		lumMix: 'neutral',
		tint: 'hue',
		hue: 'hue',
		saturation: 'rgb',
		colorBoost: 'rgb'
	} satisfies Record<string, string>;
	const parameterAccentByName = new Map(Object.entries(parameterAccents));

	let {
		itemId,
		itemIds = [],
		onedit,
		onautobalance,
		onpick,
		compact = false
	}: {
		itemId: string | null;
		itemIds?: string[];
		onedit: () => void;
		onautobalance?: () => void;
		onpick?: (kind: ColorPickerKind) => void;
		compact?: boolean;
	} = $props();

	let showMore = $state(false);
	let wheelDrafts = $state<Record<string, { hue: number; amount: number }>>({});
	let parameterDrafts = $state<Record<string, number>>({});
	let wheelGrid: HTMLDivElement | null = $state(null);
	let wheelSize = $state(80);
	let draftSourceItemId: string | null = null;
	let draftTargetItemIds: string[] = [];

	onMount(() => {
		if (!wheelGrid) return;
		const updateSize = () => {
			if (!wheelGrid) return;
			const styles = getComputedStyle(wheelGrid);
			const columnGap = Number.parseFloat(styles.columnGap) || 0;
			const slotWidth =
				(wheelGrid.clientWidth - columnGap * (wheelDescriptors.length - 1)) /
				wheelDescriptors.length;
			const slotHeight = wheelGrid.clientHeight - DOCK_WHEEL_EXTRAS_PX;
			wheelSize = Math.max(
				MIN_DOCK_WHEEL_SIZE,
				Math.min(MAX_DOCK_WHEEL_SIZE, Math.floor(Math.min(slotWidth - 8, slotHeight)))
			);
		};
		updateSize();
		if (!globalThis.ResizeObserver) return;
		const observer = new globalThis.ResizeObserver(updateSize);
		observer.observe(wheelGrid);
		return () => observer.disconnect();
	});

	onDestroy(() => {
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
	});

	$effect(() => {
		const nextItemId = itemId;
		if (!draftSourceItemId || draftSourceItemId === nextItemId) return;
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
		draftSourceItemId = null;
		draftTargetItemIds = [];
		wheelDrafts = {};
		parameterDrafts = {};
	});

	const item = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	const wheelEffect = $derived(
		(item ? resolveAnimatedEffectsAt(item, timelineStore.currentFrame) : undefined)?.find(
			(effect): effect is GpuEffect => effect.type === 'gpu' && effect.effectId === EFFECT_ID
		)
	);
	const displayEffect = $derived<GpuEffect>(
		wheelEffect ?? {
			id: '__color-wheels__',
			type: 'gpu',
			effectId: EFFECT_ID,
			enabled: true,
			params: defaults
		}
	);
	const targetItemIds = $derived(
		resolveEditableColorTargetIds(itemId, itemIds, timelineStore.itemById, timelineStore.tracks)
	);
	const controlsEnabled = $derived(targetItemIds.length > 0 && wheelEffect?.enabled !== false);
	const targetWheelEffects = $derived(
		targetItemIds.map((id) =>
			resolveAnimatedEffectsAt(timelineStore.itemById.get(id)!, timelineStore.currentFrame)?.find(
				(effect): effect is GpuEffect => effect.type === 'gpu' && effect.effectId === EFFECT_ID
			)
		)
	);

	function schema(name: string): GpuNumberParamSchema | undefined {
		const entry = definition.schema.find((candidate) => candidate.name === name);
		return entry?.type === undefined || entry?.type === 'number' ? entry : undefined;
	}

	function label(name: string): string {
		const param = schema(name);
		return param ? gpuParamLabel(param) : name;
	}

	function read(name: string): number {
		return Number(wheelEffect?.params[name] ?? defaults[name] ?? 0);
	}

	function parameterIsMixed(name: string): boolean {
		if (targetWheelEffects.length < 2) return false;
		const values = targetWheelEffects.map((effect) =>
			Number(effect?.params[name] ?? defaults[name] ?? 0)
		);
		return values.some((value) => Math.abs(value - (values[0] ?? 0)) > 0.0001);
	}

	function wheelIsMixed(descriptor: (typeof wheelDescriptors)[number]): boolean {
		return [descriptor.hue, descriptor.amount, descriptor.level].some(parameterIsMixed);
	}

	function wheelValue(descriptor: (typeof wheelDescriptors)[number]): {
		hue: number;
		amount: number;
	} {
		return (
			wheelDrafts[descriptor.hue] ?? {
				hue: read(descriptor.hue),
				amount: read(descriptor.amount)
			}
		);
	}

	function parameterValue(name: string): number {
		return parameterDrafts[name] ?? read(name);
	}

	function preview(updates: Record<string, number>): void {
		if (!itemId || !controlsEnabled) return;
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
			updates,
			effectIds,
			draftTargetItemIds
		);
	}

	function commit(updates: Record<string, number>): void {
		if (!itemId) return;
		const commitTargetItemIds = draftSourceItemId ? draftTargetItemIds : targetItemIds;
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
		draftSourceItemId = null;
		draftTargetItemIds = [];
		if (wheelEffect?.enabled === false || commitTargetItemIds.length === 0) return;
		if (
			setAnimatedGpuEffectParamsOnItems(
				commitTargetItemIds,
				EFFECT_ID,
				timelineStore.currentFrame,
				updates,
				() => autoKeyframeStore.recording
			)
		)
			onedit();
	}

	function resetWheel(descriptor: (typeof wheelDescriptors)[number]): void {
		commit({
			[descriptor.hue]: Number(defaults[descriptor.hue] ?? 0),
			[descriptor.amount]: Number(defaults[descriptor.amount] ?? 0),
			[descriptor.level]: Number(defaults[descriptor.level] ?? 0)
		});
	}

	function updateParameter(name: string, value: number): void {
		if (!controlsEnabled) return;
		parameterDrafts[name] = value;
		preview({ [name]: value });
	}

	function commitParameter(name: string, value: number): void {
		if (!controlsEnabled) return;
		delete parameterDrafts[name];
		commit({ [name]: value });
	}

	function cancelParameter(name: string): void {
		delete parameterDrafts[name];
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
		draftSourceItemId = null;
		draftTargetItemIds = [];
	}

	function parameterDisplay(name: string) {
		const param = schema(name);
		return (
			parameterDisplayByName.get(name) ?? {
				scale: 1,
				bias: 0,
				step: Number(param?.step ?? 1),
				decimals: Number(param?.step ?? 1) >= 1 ? 0 : 2,
				suffix: ''
			}
		);
	}

	function displayParameter(name: string): number | null {
		if (parameterIsMixed(name) && parameterDrafts[name] === undefined) return null;
		const display = parameterDisplay(name);
		return parameterValue(name) * display.scale + display.bias;
	}

	function parameterFromDisplay(name: string, value: number): number {
		const display = parameterDisplay(name);
		return normalizeLevel(name, (value - display.bias) / display.scale);
	}

	function parameterDisplayRange(name: string) {
		const param = schema(name);
		const display = parameterDisplay(name);
		return {
			min: Number(param?.min ?? 0) * display.scale + display.bias,
			max: Number(param?.max ?? 0) * display.scale + display.bias
		};
	}

	function resetParameter(name: string): void {
		commitParameter(name, Number(defaults[name] ?? 0));
	}

	const relativeFrame = $derived(
		item
			? Math.max(0, Math.min(item.durationInFrames - 1, timelineStore.currentFrame - item.from))
			: 0
	);
	const playheadInsideItem = $derived(
		item !== undefined &&
			timelineStore.currentFrame >= item.from &&
			timelineStore.currentFrame < item.from + item.durationInFrames
	);

	function keyProperties(names: readonly string[]): KeyframeProperty[] {
		if (!wheelEffect) return [];
		return names.flatMap((name) => {
			const property = getGpuEffectKeyframeProperty(wheelEffect, name);
			return property ? [property] : [];
		});
	}

	/** Item-relative key frames shared by a control's parameters, ascending. */
	function keyFrames(names: readonly string[]): number[] {
		const frames = new Set<number>();
		for (const property of keyProperties(names))
			for (const frame of item?.keyframes?.[property]?.frames ?? []) frames.add(frame);
		return [...frames].sort((left, right) => left - right);
	}

	/** Add keys for every parameter of a control at the playhead, or remove them. */
	function toggleKeys(names: readonly string[]): void {
		if (!itemId || !item || !playheadInsideItem) return;
		const onKey = keyFrames(names).includes(relativeFrame);
		if (onKey) {
			const refs = keyProperties(names).flatMap((property) =>
				item.keyframes?.[property]?.frames.includes(relativeFrame)
					? [{ property, frame: relativeFrame }]
					: []
			);
			if (removeKeyframes(itemId, refs)) onedit();
			return;
		}
		const values = Object.fromEntries(names.map((name) => [name, parameterValue(name)]));
		if (
			setAnimatedGpuEffectParamsOnItems(
				targetItemIds,
				EFFECT_ID,
				timelineStore.currentFrame,
				values,
				() => true
			)
		)
			onedit();
	}

	function seekKey(frame: number): void {
		if (item) setCurrentFrame(item.from + frame);
	}

	function wheelNames(descriptor: (typeof wheelDescriptors)[number]): string[] {
		return [descriptor.level, descriptor.hue, descriptor.amount];
	}

	function normalizeLevel(name: string, value: number): number {
		const param = schema(name);
		if (!param) return value;
		return Math.min(Number(param.max), Math.max(Number(param.min), value));
	}

	function displayLevelNumber(descriptor: (typeof wheelDescriptors)[number]): number {
		return parameterValue(descriptor.level) * descriptor.display.scale + descriptor.display.bias;
	}

	function displayLevel(descriptor: (typeof wheelDescriptors)[number]): number | null {
		return parameterIsMixed(descriptor.level) && parameterDrafts[descriptor.level] === undefined
			? null
			: displayLevelNumber(descriptor);
	}

	function levelFromDisplay(descriptor: (typeof wheelDescriptors)[number], value: number): number {
		return normalizeLevel(
			descriptor.level,
			(value - descriptor.display.bias) / descriptor.display.scale
		);
	}

	function displayRange(descriptor: (typeof wheelDescriptors)[number]) {
		const levelSchema = schema(descriptor.level);
		return {
			min: Number(levelSchema?.min ?? 0) * descriptor.display.scale + descriptor.display.bias,
			max: Number(levelSchema?.max ?? 0) * descriptor.display.scale + descriptor.display.bias
		};
	}

	function displayedChannels(descriptor: (typeof wheelDescriptors)[number]): WheelChannels {
		const wheel = wheelValue(descriptor);
		const master = displayLevelNumber(descriptor);
		const deviations = wheelChannelsFromHueAmount(wheel.hue, wheel.amount);
		return [
			master + deviations[0] * descriptor.display.scale,
			master + deviations[1] * descriptor.display.scale,
			master + deviations[2] * descriptor.display.scale
		];
	}

	function updateChannel(
		descriptor: (typeof wheelDescriptors)[number],
		index: 0 | 1 | 2,
		value: number,
		mode: 'live' | 'commit'
	): void {
		const range = displayRange(descriptor);
		const channels = displayedChannels(descriptor);
		channels[index] = Math.max(
			range.min - descriptor.display.scale,
			Math.min(range.max + descriptor.display.scale, value)
		);
		const mean = (channels[0] + channels[1] + channels[2]) / 3;
		const normalizedChannels: WheelChannels = [
			(channels[0] - mean) / descriptor.display.scale,
			(channels[1] - mean) / descriptor.display.scale,
			(channels[2] - mean) / descriptor.display.scale
		];
		const wheel = hueAmountFromWheelChannels(normalizedChannels);
		const updates = {
			[descriptor.level]: Math.round(levelFromDisplay(descriptor, mean) * 10_000) / 10_000,
			[descriptor.hue]: Math.round(wheel.hue * 10) / 10,
			[descriptor.amount]: Math.round(wheel.amount * 1000) / 1000
		};
		if (mode === 'live') {
			parameterDrafts[descriptor.level] = updates[descriptor.level];
			wheelDrafts[descriptor.hue] = {
				hue: updates[descriptor.hue],
				amount: updates[descriptor.amount]
			};
			preview(updates);
			return;
		}
		delete parameterDrafts[descriptor.level];
		delete wheelDrafts[descriptor.hue];
		commit(updates);
	}

	function cancelChannel(descriptor: (typeof wheelDescriptors)[number]): void {
		delete parameterDrafts[descriptor.level];
		delete wheelDrafts[descriptor.hue];
		const previewTargetItemId = draftTargetItemIds[0];
		if (previewTargetItemId) colorPreviewStore.clearEffectDraft(previewTargetItemId);
		draftSourceItemId = null;
		draftTargetItemIds = [];
	}

	function ringFill(descriptor: (typeof wheelDescriptors)[number]): number {
		return Math.max(
			0,
			Math.min(
				1,
				(parameterValue(descriptor.level) - descriptor.ring.min) /
					Math.max(0.0001, descriptor.ring.max - descriptor.ring.min)
			)
		);
	}
</script>

<section
	class="primaries flex h-full min-h-0 flex-col overflow-hidden"
	aria-label={gpuEffectLabel(definition)}
	data-color-primaries
>
	{#snippet field(name: string)}
		{@const param = schema(name)}
		{@const display = parameterDisplay(name)}
		{@const range = parameterDisplayRange(name)}
		{#if param}
			<div class="field" data-color-field={name}>
				<div class="field-head">
					<Tip label={gpuParamLabel(param)}>
						{#snippet trigger(props)}
							<span {...props} class="field-label">{gpuParamLabel(param)}</span>
						{/snippet}
					</Tip>
					<PropertyKeyControl
						label={gpuParamLabel(param)}
						frames={keyFrames([name])}
						currentFrame={relativeFrame}
						disabled={!controlsEnabled || !playheadInsideItem}
						collapseNav
						ontoggle={() => toggleKeys([name])}
						onseek={seekKey}
					/>
					{#if parameterIsMixed(name) || !Object.is(parameterValue(name), Number(defaults[name] ?? 0))}
						<Tip label={m.video_editor_color_reset_parameter({ parameter: gpuParamLabel(param) })}>
							{#snippet trigger(props)}
								<button
									{...props}
									type="button"
									class="reset"
									disabled={!controlsEnabled}
									aria-label={m.video_editor_color_reset_parameter({
										parameter: gpuParamLabel(param)
									})}
									onclick={() => resetParameter(name)}
								>
									<ThemeIcon role="undo" class="size-3" />
								</button>
							{/snippet}
						</Tip>
					{/if}
				</div>
				<ScrubField
					boxed
					disabled={!controlsEnabled}
					ariaLabel={gpuParamLabel(param)}
					value={displayParameter(name)}
					min={range.min}
					max={range.max}
					step={display.step}
					precision={display.decimals}
					suffix={display.suffix}
					placeholder={m.image_editor_mixed_value()}
					onValueChange={(next) => updateParameter(name, parameterFromDisplay(name, next))}
					onValueCommit={(next) => commitParameter(name, parameterFromDisplay(name, next))}
					onValueCancel={() => cancelParameter(name)}
				/>
				<Slider
					disabled={!controlsEnabled}
					class="wheel-thumb [&_[data-slot=slider-thumb]]:shadow-none"
					min={range.min}
					max={range.max}
					step={display.step}
					value={displayParameter(name) ??
						Number(defaults[name] ?? 0) * display.scale + display.bias}
					ariaValueText={parameterIsMixed(name) ? m.image_editor_mixed_value() : undefined}
					ariaLabel={gpuParamLabel(param)}
					onValueChange={(nextValue) =>
						updateParameter(name, parameterFromDisplay(name, nextValue))}
					onValueCommit={(nextValue) =>
						commitParameter(name, parameterFromDisplay(name, nextValue))}
					onValueCancel={() => cancelParameter(name)}
					onKeydown={(event) => event.stopPropagation()}
				/>
			</div>
		{/if}
	{/snippet}

	<ColorEffectHeader
		{itemId}
		{itemIds}
		effectId={EFFECT_ID}
		label={gpuEffectLabel(definition)}
		{onedit}
		{compact}
	/>

	<div class="wheel-row">
		<div class="tool-strip" role="group" aria-label={m.video_editor_color_balance()}>
			<Tip
				label={m.video_editor_color_tool_auto_balance()}
				hint={m.video_editor_color_tool_auto_balance_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="tool"
						disabled={!itemId || !onautobalance || !controlsEnabled}
						aria-label={m.video_editor_color_auto_balance()}
						onclick={() => onautobalance?.()}
					>
						<span class="auto-badge">A</span>
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_color_tool_white_balance()}
				hint={m.video_editor_color_tool_white_balance_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="tool"
						disabled={!itemId || !onpick || !controlsEnabled}
						aria-label={m.video_editor_color_pick_white_balance()}
						onclick={() => onpick?.('white-balance')}
					>
						<ProtectedIcon icon="editor-eyedropper" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_color_tool_black_point()}
				hint={m.video_editor_color_tool_black_point_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="tool"
						disabled={!itemId || !onpick || !controlsEnabled}
						aria-label={m.video_editor_color_pick_black_point()}
						onclick={() => onpick?.('black-point')}
					>
						<span class="relative">
							<ProtectedIcon icon="editor-eyedropper" class="size-3.5" />
							<span class="pick-dot pick-dot-black"></span>
						</span>
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_color_tool_white_point()}
				hint={m.video_editor_color_tool_white_point_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="tool"
						disabled={!itemId || !onpick || !controlsEnabled}
						aria-label={m.video_editor_color_pick_white_point()}
						onclick={() => onpick?.('white-point')}
					>
						<span class="relative">
							<ProtectedIcon icon="editor-eyedropper" class="size-3.5" />
							<span class="pick-dot pick-dot-white"></span>
						</span>
					</button>
				{/snippet}
			</Tip>
		</div>
		<div bind:this={wheelGrid} class="wheels">
			{#each wheelDescriptors as descriptor (descriptor.hue)}
				{@const value = wheelValue(descriptor)}
				{@const levelSchema = schema(descriptor.level)}
				{@const levelRange = displayRange(descriptor)}
				{@const channels = displayedChannels(descriptor)}
				<div class="wheel-cell" data-color-wheel={descriptor.level}>
					<div class="wheel-head">
						<span class="wheel-label">{label(descriptor.level)}</span>
						<PropertyKeyControl
							label={label(descriptor.level)}
							frames={keyFrames(wheelNames(descriptor))}
							currentFrame={relativeFrame}
							disabled={!controlsEnabled || !playheadInsideItem}
							collapseNav
							ontoggle={() => toggleKeys(wheelNames(descriptor))}
							onseek={seekKey}
						/>
						{#if wheelNames(descriptor).some((name) => !Object.is(parameterValue(name), Number(defaults[name] ?? 0)))}
							<Tip
								label={m.video_editor_color_reset_parameter({ parameter: label(descriptor.level) })}
							>
								{#snippet trigger(props)}
									<button
										{...props}
										type="button"
										class="reset"
										disabled={!controlsEnabled}
										aria-label={m.video_editor_color_reset_parameter({
											parameter: label(descriptor.level)
										})}
										onclick={() => resetWheel(descriptor)}
									>
										<ThemeIcon role="undo" class="size-3" />
									</button>
								{/snippet}
							</Tip>
						{/if}
					</div>
					<div class="relative shrink-0" style:width="{wheelSize}px" style:height="{wheelSize}px">
						<EditorColorWheel
							label={label(descriptor.level)}
							{value}
							disabled={!controlsEnabled}
							mixed={wheelIsMixed(descriptor)}
							ringFill={ringFill(descriptor)}
							ringFrom={descriptor.ring.fromDeg}
							onpreview={(next) => {
								wheelDrafts[descriptor.hue] = next;
								preview({ [descriptor.hue]: next.hue, [descriptor.amount]: next.amount });
							}}
							oncommit={(next) => {
								commit({ [descriptor.hue]: next.hue, [descriptor.amount]: next.amount });
								delete wheelDrafts[descriptor.hue];
							}}
							oncancel={() => cancelChannel(descriptor)}
						/>
					</div>
					{#if levelSchema}
						<div class="wheel-values" style:width="{Math.max(wheelSize, 132)}px">
							{#if descriptor.masterChip}
								<ScrubField
									disabled={!controlsEnabled}
									ariaLabel={m.video_editor_color_wheel_master({ wheel: label(descriptor.level) })}
									value={displayLevel(descriptor)}
									min={levelRange.min}
									max={levelRange.max}
									step={descriptor.display.step}
									precision={descriptor.display.decimals}
									valueWidth="100%"
									class="wheel-chip"
									placeholder={m.image_editor_mixed_value()}
									onValueChange={(next) =>
										updateParameter(descriptor.level, levelFromDisplay(descriptor, next))}
									onValueCommit={(next) =>
										commitParameter(descriptor.level, levelFromDisplay(descriptor, next))}
									onValueCancel={() => cancelParameter(descriptor.level)}
								/>
							{/if}
							{#each channelIndices as channelIndex (channelIndex)}
								<ScrubField
									disabled={!controlsEnabled}
									ariaLabel={m.video_editor_color_wheel_channel({
										wheel: label(descriptor.level),
										channel: channelLabels[channelIndex]()
									})}
									value={wheelIsMixed(descriptor) ? null : channels[channelIndex]}
									min={levelRange.min - descriptor.display.scale}
									max={levelRange.max + descriptor.display.scale}
									step={descriptor.display.step}
									precision={descriptor.display.decimals}
									valueWidth="100%"
									class="wheel-chip wheel-chip-{channelNames[channelIndex]}"
									placeholder={m.image_editor_mixed_value()}
									onValueChange={(next) => updateChannel(descriptor, channelIndex, next, 'live')}
									onValueCommit={(next) => updateChannel(descriptor, channelIndex, next, 'commit')}
									onValueCancel={() => cancelChannel(descriptor)}
								/>
							{/each}
						</div>
						<div style:width="{Math.max(wheelSize, 132)}px" class="max-w-full">
							<Slider
								disabled={!controlsEnabled}
								class="wheel-thumb [&_[data-slot=slider-thumb]]:shadow-none"
								min={levelRange.min}
								max={levelRange.max}
								step={descriptor.display.step}
								value={displayLevel(descriptor) ?? descriptor.display.bias}
								ariaValueText={parameterIsMixed(descriptor.level)
									? m.image_editor_mixed_value()
									: undefined}
								ariaLabel={m.video_editor_color_wheel_master({ wheel: label(descriptor.level) })}
								onValueChange={(nextValue) =>
									updateParameter(descriptor.level, levelFromDisplay(descriptor, nextValue))}
								onValueCommit={(nextValue) =>
									commitParameter(descriptor.level, levelFromDisplay(descriptor, nextValue))}
								onValueCancel={() => cancelParameter(descriptor.level)}
								onKeydown={(event) => event.stopPropagation()}
							/>
						</div>
					{/if}
				</div>
			{/each}
		</div>
	</div>

	<div class="fields" data-color-fields>
		{#each MAIN_PARAMETERS as name (name)}
			{@render field(name)}
		{/each}
		<button
			type="button"
			class="more"
			aria-expanded={showMore}
			onclick={() => (showMore = !showMore)}
			data-color-more
		>
			{showMore ? m.video_editor_color_fewer() : m.video_editor_color_more()}
			<ThemeIcon role={showMore ? 'chevron-up' : 'chevron-down'} class="size-3" />
		</button>
	</div>
	{#if showMore}
		<div class="fields fields-more" data-color-fields-more>
			{#each MORE_PARAMETERS as name (name)}
				{@render field(name)}
			{/each}
		</div>
	{/if}
</section>

<style>
	.wheel-row {
		display: flex;
		min-height: 0;
		flex: 1;
		gap: 0.25rem;
		padding: 0.375rem 0.5rem 0.25rem;
	}
	.tool-strip {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		padding-top: 1.5rem;
	}
	.tool {
		display: grid;
		width: 1.75rem;
		height: 1.75rem;
		place-items: center;
		border-radius: 0.25rem;
		color: var(--video-editor-muted);
	}
	.auto-badge {
		display: grid;
		width: 1rem;
		height: 1rem;
		place-items: center;
		border-radius: 999px;
		border: 1px solid currentColor;
		font-size: 10px;
		font-weight: 600;
		line-height: 1;
	}
	.pick-dot {
		position: absolute;
		inset-inline-end: -0.125rem;
		bottom: -0.125rem;
		width: 0.375rem;
		height: 0.375rem;
		border-radius: 999px;
		border: 1px solid var(--video-editor-muted);
	}
	.pick-dot-black {
		background: var(--video-editor-scope-bg);
	}
	.pick-dot-white {
		background: var(--video-editor-scope-trace);
	}
	.wheels {
		display: grid;
		min-width: 0;
		min-height: 0;
		flex: 1;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		column-gap: 0.75rem;
	}
	.wheel-cell {
		display: flex;
		min-width: 0;
		min-height: 0;
		flex-direction: column;
		align-items: center;
		gap: 0.25rem;
	}
	.wheel-head {
		display: flex;
		height: 1.375rem;
		align-items: center;
		gap: 0.125rem;
	}
	.wheel-label {
		font-size: 12px;
		font-weight: 600;
		margin-inline-end: 0.125rem;
	}
	.wheel-values {
		display: grid;
		max-width: 100%;
		grid-auto-columns: minmax(0, 1fr);
		grid-auto-flow: column;
		gap: 0.125rem;
	}
	.fields {
		display: grid;
		flex-shrink: 0;
		grid-template-columns: repeat(6, minmax(0, 1fr)) auto;
		align-items: end;
		gap: 0.25rem 0.625rem;
		border-top: 1px solid var(--video-editor-border);
		padding: 0.375rem 0.625rem 0.5rem;
	}
	.fields-more {
		grid-template-columns: repeat(8, minmax(0, 1fr));
	}
	.field {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.125rem;
	}
	.field-head {
		display: flex;
		min-width: 0;
		align-items: center;
	}
	.field-label {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.reset {
		display: grid;
		width: 1.25rem;
		height: 1.25rem;
		flex-shrink: 0;
		place-items: center;
		border-radius: 0.25rem;
		color: var(--video-editor-muted);
	}
	.more {
		display: inline-flex;
		height: 1.75rem;
		align-items: center;
		gap: 0.25rem;
		border-radius: 0.25rem;
		padding-inline: 0.5rem;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.tool:hover:not(:disabled),
	.reset:hover:not(:disabled),
	.more:hover {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.tool:focus-visible,
	.reset:focus-visible,
	.more:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.tool:disabled,
	.reset:disabled {
		cursor: not-allowed;
		opacity: 0.3;
	}

	:global(.wheel-chip) {
		height: 1.375rem;
		width: 100%;
		min-width: 0;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.25rem;
		background: var(--video-editor-field);
		padding-inline: 0;
		color: var(--video-editor-field-text);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
		text-align: center;
		outline: none;
	}
	:global(.wheel-chip-red) {
		box-shadow: inset 0 -2px 0 var(--video-editor-scope-red);
	}
	:global(.wheel-chip-green) {
		box-shadow: inset 0 -2px 0 var(--video-editor-scope-green);
	}
	:global(.wheel-chip-blue) {
		box-shadow: inset 0 -2px 0 var(--video-editor-scope-blue);
	}
	:global(.wheel-chip:focus-visible) {
		border-color: var(--video-editor-focus-border);
	}

	:global(.wheel-thumb) {
		height: 0.75rem;
		max-width: 100%;
		cursor: ew-resize;
	}
	:global(.wheel-thumb [data-slot='slider-track']) {
		height: 0.625rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 999px;
		background: repeating-linear-gradient(
			90deg,
			var(--video-editor-grid-strong) 0 1px,
			var(--video-editor-control) 1px 5px
		);
	}
	:global(.wheel-thumb [data-slot='slider-range']) {
		background: transparent;
	}
	:global(.wheel-thumb [data-slot='slider-thumb']) {
		border: 1px solid var(--video-editor-border);
		background: var(--video-editor-text);
		box-shadow: none;
	}

	@media (pointer: coarse) {
		:global(.wheel-thumb) {
			height: 2.75rem;
		}
		.tool,
		.reset {
			min-width: 2.75rem;
			min-height: 2.75rem;
		}
	}
</style>
