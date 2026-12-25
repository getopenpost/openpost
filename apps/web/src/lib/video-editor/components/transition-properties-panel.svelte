<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import {
		ColorRow,
		NumberControl,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type {
		TimelineTransition,
		TransitionDirection,
		TransitionPropertyValue,
		TransitionTiming
	} from '#lib/video-editor/project/types.ts';
	import {
		removeTransition,
		transitionsStore,
		updateTransition,
		updateTransitionPresentation
	} from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { getMaxTransitionDuration } from '#lib/video-editor/timeline/transition-planner.ts';
	import { yourDefinitions } from '#lib/video-editor/definitions/project.ts';
	import { definitionStatus } from '#lib/video-editor/definitions/status.svelte.ts';
	import {
		definitionReference,
		isDefinitionReference,
		isTransitionDefinition
	} from '#lib/video-editor/definitions/types.ts';
	import DefinitionNotice from './definitions/definition-notice.svelte';
	import { transitionRegistry } from '#lib/video-editor/transitions/index.ts';
	import { defaultTransitionProperties } from '#lib/video-editor/transitions/default-properties.ts';
	import {
		localizedTransitionLabel,
		localizedTransitionOptionLabel
	} from '#lib/video-editor/transitions/labels.ts';
	import type {
		TransitionCategory,
		TransitionDefinition,
		TransitionParameterDefinition
	} from '#lib/video-editor/transitions/types.ts';

	let {
		transitionId,
		onedit,
		onremove = () => {}
	}: {
		transitionId: string;
		onedit: () => void;
		onremove?: () => void;
	} = $props();

	const BEZIER_POINTS = [
		{ key: 'x1', fallback: 0.25 },
		{ key: 'y1', fallback: 0.1 },
		{ key: 'x2', fallback: 0.25 },
		{ key: 'y2', fallback: 1 }
	] as const;
	const transition = $derived(
		transitionsStore.list.find((candidate) => candidate.id === transitionId)
	);
	const definition = $derived.by(() => {
		// A project's own transitions become available once they are compiled.
		void definitionStatus.revision;
		return (
			transitionRegistry.getDefinition(transition?.presentation ?? 'fade') ??
			transitionRegistry.getDefinition('fade')
		);
	});
	const definitions = $derived([
		...yourDefinitions()
			.filter(isTransitionDefinition)
			.flatMap((custom) => transitionRegistry.getDefinition(definitionReference(custom)) ?? []),
		...transitionRegistry.getDefinitions()
	]);
	const categories = [
		'basic',
		'dissolve',
		'motion',
		'wipe',
		'iris',
		'shape',
		'custom'
	] satisfies TransitionCategory[];

	const parameterLabels = {
		Blur: m.common_blur,
		Blocks: m.video_editor_transition_parameter_blocks,
		Burn: m.video_editor_transition_parameter_burn,
		Chroma: m.video_editor_gpu_param_chroma,
		Color: m.video_editor_marker_color,
		Density: m.video_editor_gpu_param_density,
		Exposure: m.common_exposure,
		'Gate Width': m.video_editor_transition_parameter_gate_width,
		Glow: m.common_glow,
		Grain: m.video_editor_transition_parameter_grain,
		Intensity: m.video_editor_gpu_param_intensity,
		'Block Size': m.video_editor_gpu_param_block_size,
		'RGB Split': m.video_editor_transition_parameter_rgb_split,
		Roll: m.video_editor_transition_parameter_roll,
		Scale: m.common_scale,
		Shake: m.video_editor_motion_shake,
		Shape: m.image_editor_shape_kind,
		Shine: m.video_editor_transition_parameter_shine,
		Size: m.video_editor_property_size,
		Slip: m.video_editor_transition_parameter_slip,
		Softness: m.video_editor_property_softness,
		Spin: m.video_editor_gpu_param_spin,
		Spread: m.video_editor_transition_parameter_spread,
		Strength: m.common_strength,
		Swirl: m.video_editor_transition_parameter_swirl,
		Turbulence: m.video_editor_transition_parameter_turbulence,
		Vignette: m.video_editor_gpu_param_vignette,
		Warmth: m.video_editor_transition_parameter_warmth,
		Warp: m.video_editor_transition_parameter_warp,
		Zoom: m.common_zoom
	};

	function transitionLabel(item: TransitionDefinition): string {
		return localizedTransitionLabel(item.id, item.label);
	}

	function categoryLabel(category: TransitionCategory): string {
		const labels = {
			basic: m.video_editor_transition_category_basic,
			dissolve: m.video_editor_transition_category_dissolve,
			motion: m.common_motion,
			wipe: m.video_editor_transition_category_wipe,
			iris: m.video_editor_transition_category_iris,
			// oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Message key matches the transition domain category.
			shape: m.video_editor_transition_category_shape,
			custom: m.video_editor_transition_category_custom
		};
		return labels[category]();
	}

	function parameterLabel(parameter: TransitionParameterDefinition): string {
		// SAFETY: Registry labels outside this closed localization map use their own fallback label.
		const key = parameter.label as keyof typeof parameterLabels;
		return parameterLabels[key]?.() ?? parameter.label;
	}

	const durationResetValue = $derived.by(() => {
		if (!transition || !definition) return 1;
		const available = maxDuration(transition);
		return Math.max(
			definition.minDuration,
			Math.min(available, definition.maxDuration, definition.defaultDuration)
		);
	});

	function pairFor(current: TimelineTransition) {
		const outgoing = timelineStore.itemById.get(current.fromItemId);
		const incoming = timelineStore.itemById.get(current.toItemId);
		return outgoing && incoming ? { outgoing, incoming } : null;
	}

	function maxDuration(current: TimelineTransition, alignment = current.alignment ?? 0.5): number {
		const pair = pairFor(current);
		if (!pair) return current.durationInFrames;
		return getMaxTransitionDuration(pair.outgoing, pair.incoming, alignment, timelineStore.fps);
	}

	function commit(updates: Parameters<typeof updateTransition>[1]): void {
		if (updateTransition(transitionId, updates)) onedit();
	}

	function choosePresentation(nextDefinition: TransitionDefinition): void {
		if (updateTransitionPresentation(transitionId, nextDefinition.id)) onedit();
	}

	function setPlacement(alignment: number): void {
		if (!transition) return;
		if (maxDuration(transition, alignment) < transition.durationInFrames) return;
		commit({ alignment });
	}

	function propertyValue(parameter: TransitionParameterDefinition): TransitionPropertyValue {
		return transition?.properties?.[parameter.key] ?? parameter.defaultValue;
	}

	function setProperty(
		parameter: TransitionParameterDefinition,
		value: TransitionPropertyValue
	): void {
		if (!transition) return;
		commit({ properties: { ...transition.properties, [parameter.key]: value } });
	}

	function parameterVisible(parameter: TransitionParameterDefinition): boolean {
		const condition = parameter.visibleWhen;
		if (!condition) return true;
		const controller = definition?.parameters?.find((candidate) => candidate.key === condition.key);
		return controller !== undefined && String(propertyValue(controller)) === condition.value;
	}

	function parameterOptions(parameter: TransitionParameterDefinition) {
		return (parameter.options ?? []).map((option) => ({
			value: option.value,
			label: localizedTransitionOptionLabel(option.value, option.label)
		}));
	}

	function rgbToHex(value: TransitionPropertyValue): string {
		if (!Array.isArray(value)) return '#000000';
		return `#${value
			.map((channel) =>
				Math.round(Math.min(1, Math.max(0, channel)) * 255)
					.toString(16)
					.padStart(2, '0')
			)
			.join('')}`;
	}

	function hexToRgb(value: string): [number, number, number] {
		return [
			Number.parseInt(value.slice(1, 3), 16) / 255,
			Number.parseInt(value.slice(3, 5), 16) / 255,
			Number.parseInt(value.slice(5, 7), 16) / 255
		];
	}

	function remove(): void {
		removeTransition(transitionId);
		onedit();
		onremove();
	}

	const timingOptions = $derived(
		(definition?.supportedTimings ?? ['linear']).map((timing) => ({
			value: timing,
			label:
				timing === 'ease-in'
					? m.video_editor_easing_ease_in()
					: timing === 'ease-out'
						? m.video_editor_easing_ease_out()
						: timing === 'ease-in-out'
							? m.video_editor_keyframe_easing_in_out()
							: timing === 'cubic-bezier'
								? m.video_editor_keyframe_easing_bezier()
								: m.video_editor_easing_linear()
		}))
	);

	const directionOptions = [
		{ value: 'from-left', label: m.video_editor_transition_direction_from_left() },
		{ value: 'from-right', label: m.video_editor_transition_direction_from_right() },
		{ value: 'from-top', label: m.video_editor_transition_direction_from_top() },
		{ value: 'from-bottom', label: m.video_editor_transition_direction_from_bottom() }
	];
</script>

{#if transition && definition}
	{@const available = maxDuration(transition)}
	<section class="flex flex-col" aria-label={m.video_editor_transition_properties()}>
		<SelectRow
			label={m.video_editor_transition_preset()}
			value={definition.id}
			options={categories.flatMap((category) =>
				definitions
					.filter((candidate) => candidate.category === category)
					.map((candidate) => ({
						value: candidate.id,
						label: transitionLabel(candidate),
						group: categoryLabel(category)
					}))
			)}
			onchange={(id) => {
				const next = definitions.find((candidate) => candidate.id === id);
				if (next) choosePresentation(next);
			}}
		/>
		{#if isDefinitionReference(transition.presentation ?? '')}
			<DefinitionNotice reference={transition.presentation!} {onedit} />
		{/if}
		<NumberControl
			label={m.video_editor_transition_duration()}
			value={transition.durationInFrames}
			defaultValue={durationResetValue}
			min={Math.min(definition.minDuration, available)}
			max={Math.max(2, Math.min(definition.maxDuration, available))}
			step={1}
			precision={0}
			unit={m.video_editor_transition_frames()}
			oncommit={(value) => commit({ durationInFrames: Math.round(value) })}
		/>
		<SegmentedRow
			label={m.video_editor_transition_placement()}
			value={String(transition.alignment ?? 0.5)}
			options={[
				{ value: '1', label: m.video_editor_transition_placement_outgoing() },
				{ value: '0.5', label: m.video_editor_transition_placement_center() },
				{ value: '0', label: m.video_editor_transition_placement_incoming() }
			].map((option) => {
				const tooShort =
					maxDuration(transition, Number(option.value)) < transition.durationInFrames;
				return {
					...option,
					disabled: tooShort,
					title: tooShort ? m.video_editor_transition_placement_too_short() : undefined
				};
			})}
			onchange={(value) => setPlacement(Number(value))}
		/>
		<SelectRow
			label={m.video_editor_transition_timing()}
			value={transition.timing ?? 'linear'}
			options={timingOptions}
			defaultValue="linear"
			onchange={(value) => commit({ timing: value as TransitionTiming })}
		/>
		{#if transition.timing === 'cubic-bezier'}
			{#each BEZIER_POINTS as point (point.key)}
				<NumberControl
					label={point.key.toUpperCase()}
					value={transition.bezierPoints?.[point.key] ?? point.fallback}
					defaultValue={point.fallback}
					min={0}
					max={1}
					step={0.01}
					oncommit={(value) =>
						commit({
							bezierPoints: {
								x1: transition.bezierPoints?.x1 ?? 0.25,
								y1: transition.bezierPoints?.y1 ?? 0.1,
								x2: transition.bezierPoints?.x2 ?? 0.25,
								y2: transition.bezierPoints?.y2 ?? 1,
								[point.key]: value
							}
						})}
				/>
			{/each}
		{/if}
		{#if definition.hasDirection}
			<SelectRow
				label={m.video_editor_shape_direction()}
				value={transition.direction ?? definition.directions?.[0] ?? 'from-left'}
				options={directionOptions.filter((option) =>
					definition.directions?.includes(option.value as TransitionDirection)
				)}
				onchange={(value) => commit({ direction: value as TransitionDirection })}
			/>
		{/if}
		{#if definition.parameters?.length}
			<div class="mt-1 flex flex-col border-t border-[var(--video-editor-border)] pt-1">
				{#each definition.parameters.filter(parameterVisible) as parameter (parameter.key)}
					{#if parameter.type === 'select'}
						<SelectRow
							label={parameterLabel(parameter)}
							value={String(propertyValue(parameter))}
							options={parameterOptions(parameter)}
							defaultValue={String(parameter.defaultValue)}
							onchange={(value) => setProperty(parameter, value)}
						/>
					{:else if parameter.type === 'color'}
						<ColorRow
							label={parameterLabel(parameter)}
							value={rgbToHex(propertyValue(parameter))}
							defaultValue={rgbToHex(parameter.defaultValue)}
							oncommit={(value) => setProperty(parameter, hexToRgb(value))}
						/>
					{:else if parameter.type === 'switch'}
						<SwitchRow
							label={parameterLabel(parameter)}
							checked={Number(propertyValue(parameter)) > 0}
							onchange={(value) => setProperty(parameter, value ? 1 : 0)}
						/>
					{:else}
						<NumberControl
							label={parameterLabel(parameter)}
							value={Number(propertyValue(parameter))}
							defaultValue={Number(parameter.defaultValue)}
							min={parameter.min ?? 0}
							max={parameter.max ?? 1}
							step={parameter.step ?? 0.01}
							unit={parameter.unit ?? ''}
							oncommit={(value) => setProperty(parameter, value)}
						/>
					{/if}
				{/each}
				<Button
					size="sm"
					variant="ghost"
					class="mt-1 self-start text-xs"
					onclick={() => commit({ properties: defaultTransitionProperties(definition) })}
				>
					<ThemeIcon role="undo" class="size-3.5" />
					{m.video_editor_transition_reset_parameters()}
				</Button>
			</div>
		{/if}
		<Button size="sm" variant="outline" class="mt-2 self-start" onclick={remove}>
			<ThemeIcon role="delete" class="size-3.5" />
			{m.video_editor_break_transition()}
		</Button>
	</section>
{/if}
