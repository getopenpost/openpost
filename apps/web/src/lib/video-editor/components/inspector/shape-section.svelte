<!-- Shape: kind, fill, stroke, its one corner radius, and per-kind geometry. -->
<script lang="ts">
	import {
		ColorRow,
		NumberControl,
		Section,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { Disclosure } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		animatedPropertyGesture,
		numberFieldGesture,
		targetsLocked
	} from '#lib/video-editor/inspector/inspector-gestures.ts';
	import {
		resolveInActiveSequence,
		sharedNumber,
		sharedValue
	} from '#lib/video-editor/inspector/resolved-at-playhead.ts';
	import type {
		KeyframeProperty,
		ShapeType,
		TimelineItem
	} from '#lib/video-editor/project/types.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { executeAtomicBoolean } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
	import { hasPathVertexKeyframes } from '#lib/video-editor/timeline/path-vertex-keyframes.ts';

	let {
		items,
		defaultOpen,
		onedit
	}: { items: TimelineItem[]; defaultOpen: boolean; onedit: () => void } = $props();

	const SHAPES: Array<{ value: ShapeType; label: string }> = [
		{ value: 'rectangle', label: m.video_editor_shape_primitive_rectangle() },
		{ value: 'circle', label: m.video_editor_shape_primitive_circle() },
		{ value: 'ellipse', label: m.video_editor_shape_primitive_ellipse() },
		{ value: 'triangle', label: m.video_editor_shape_primitive_triangle() },
		{ value: 'star', label: m.video_editor_shape_primitive_star() },
		{ value: 'polygon', label: m.video_editor_shape_primitive_polygon() },
		{ value: 'heart', label: m.video_editor_shape_primitive_heart() },
		{ value: 'path', label: m.video_editor_shape_primitive_pen() }
	];
	const RADIUS_SHAPES = new Set(['rectangle', 'triangle', 'star', 'polygon']);

	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));
	const view = (item: TimelineItem) => resolved.get(item.id) ?? item;
	const shapeType = $derived(sharedValue(items, (item) => item.shapeType ?? 'rectangle'));
	const topologyLocked = $derived(
		items.some((item) => item.shapeType === 'path' && hasPathVertexKeyframes(item.keyframes))
	);
	const isMask = $derived(items.some((item) => item.isMask));
	const fillEnabled = $derived(sharedValue(items, (item) => item.fillEnabled ?? true));
	const fillType = $derived(sharedValue(items, (item) => item.fillType ?? 'solid'));
	const strokeEnabled = $derived(sharedValue(items, (item) => item.strokeEnabled ?? false));
	const lineJoin = $derived(sharedValue(items, (item) => item.strokeLineJoin ?? 'miter'));

	function commitEach(patch: (item: TimelineItem) => Partial<TimelineItem>): void {
		if (locked) return;
		const changed = executeAtomicBoolean('UPDATE_SHAPE_PROPERTIES', () =>
			items
				.map((item) => updateItemProperties(item.id, patch(item), 'UPDATE_SHAPE_PROPERTIES'))
				.some(Boolean)
		);
		if (changed) onedit();
	}

	function commit(patch: Partial<TimelineItem>): void {
		commitEach(() => patch);
	}

	const targets = { items: () => items, onedit: () => onedit() };
	const animated = (
		property: KeyframeProperty,
		clamp: (value: number) => number = (value) => value
	) => animatedPropertyGesture(targets, (value) => ({ [property]: clamp(value) }));
	const clampTo = (min: number, max: number) => (value: number) =>
		Math.max(min, Math.min(max, value));

	const gestures = {
		strokeWidth: animated('strokeWidth', clampTo(0, 500)),
		trimPathStart: animated('trimPathStart', clampTo(0, 100)),
		trimPathEnd: animated('trimPathEnd', clampTo(0, 100)),
		trimPathOffset: animated('trimPathOffset', clampTo(-360, 360)),
		taperStartWidth: animated('taperStartWidth', clampTo(0, 200)),
		taperStartLength: animated('taperStartLength', clampTo(0, 100)),
		taperEndWidth: animated('taperEndWidth', clampTo(0, 200)),
		taperEndLength: animated('taperEndLength', clampTo(0, 100)),
		shapeCornerRadius: numberFieldGesture(
			targets,
			'UPDATE_SHAPE_PROPERTIES',
			'shapeCornerRadius',
			clampTo(0, 1000)
		),
		gradientAngle: numberFieldGesture(
			targets,
			'UPDATE_SHAPE_PROPERTIES',
			'gradientAngle',
			clampTo(-360, 360)
		),
		shapePoints: numberFieldGesture(targets, 'UPDATE_SHAPE_PROPERTIES', 'shapePoints', (value) =>
			Math.round(clampTo(3, 64)(value))
		),
		shapeInnerRadius: numberFieldGesture(
			targets,
			'UPDATE_SHAPE_PROPERTIES',
			'shapeInnerRadius',
			clampTo(0.05, 0.95)
		),
		strokeMiterLimit: numberFieldGesture(
			targets,
			'UPDATE_SHAPE_PROPERTIES',
			'strokeMiterLimit',
			clampTo(1, 100)
		)
	};

	const TRIM = [
		{
			key: 'trimPathStart',
			label: m.video_editor_shape_trim_start(),
			min: 0,
			max: 100,
			fallback: 0,
			unit: '%'
		},
		{
			key: 'trimPathEnd',
			label: m.video_editor_shape_trim_end(),
			min: 0,
			max: 100,
			fallback: 100,
			unit: '%'
		},
		{
			key: 'trimPathOffset',
			label: m.video_editor_shape_trim_offset(),
			min: -360,
			max: 360,
			fallback: 0,
			unit: '°'
		}
	] as const;
	const TAPER = [
		{
			key: 'taperStartWidth',
			label: m.video_editor_shape_taper_start_width(),
			min: 0,
			max: 200,
			fallback: 100,
			unit: '%'
		},
		{
			key: 'taperStartLength',
			label: m.video_editor_shape_taper_start_length(),
			min: 0,
			max: 100,
			fallback: 0,
			unit: '%'
		},
		{
			key: 'taperEndWidth',
			label: m.video_editor_shape_taper_end_width(),
			min: 0,
			max: 200,
			fallback: 100,
			unit: '%'
		},
		{
			key: 'taperEndLength',
			label: m.video_editor_shape_taper_end_length(),
			min: 0,
			max: 100,
			fallback: 0,
			unit: '%'
		}
	] as const;
	const strokeShaped = $derived(
		items.some((item) =>
			[...TRIM, ...TAPER].some((spec) => (view(item)[spec.key] ?? spec.fallback) !== spec.fallback)
		)
	);

	function swapGradient(): void {
		commitEach((item) => {
			const start = item.gradientStartColor ?? item.fillColor ?? '#f97316';
			const end = item.gradientEndColor ?? '#fb7185';
			return { fillColor: end, gradientStartColor: end, gradientEndColor: start };
		});
	}
</script>

{#snippet numbers(specs: typeof TRIM | typeof TAPER)}
	{#each specs as spec (spec.key)}
		<NumberControl
			label={spec.label}
			disabled={locked}
			value={sharedNumber(items, (item) => view(item)[spec.key] ?? spec.fallback, 0.01)}
			defaultValue={spec.fallback}
			min={spec.min}
			max={spec.max}
			step={1}
			unit={spec.unit}
			{...gestures[spec.key]}
		/>
	{/each}
{/snippet}

<Section id="inspector.shape" label={m.video_editor_shape()} {defaultOpen}>
	<div class="flex flex-col px-2.5">
		<SelectRow
			label={m.video_editor_shape_kind()}
			value={shapeType}
			options={SHAPES}
			disabled={locked || topologyLocked}
			tooltip={topologyLocked ? m.video_editor_path_topology_locked() : undefined}
			onchange={(next) => commit({ shapeType: next as ShapeType })}
		/>
		{#if !isMask}
			<SwitchRow
				label={m.video_editor_shape_fill_enabled()}
				checked={fillEnabled}
				disabled={locked}
				onchange={(next) => commit({ fillEnabled: next })}
			/>
			{#if fillEnabled !== false}
				<SegmentedRow
					label={m.video_editor_shape_fill_style()}
					value={fillType}
					disabled={locked}
					options={[
						{ value: 'solid', label: m.video_editor_shape_fill_solid() },
						{ value: 'linear', label: m.video_editor_shape_fill_linear() }
					]}
					onchange={(next) => commit({ fillType: next })}
				/>
				{#if fillType === 'linear'}
					<ColorRow
						label={m.video_editor_shape_gradient_start()}
						value={sharedValue(
							items,
							(item) => item.gradientStartColor ?? item.fillColor ?? '#f97316'
						) ?? '#f97316'}
						disabled={locked}
						oncommit={(next) => commit({ gradientStartColor: next })}
					/>
					<ColorRow
						label={m.video_editor_shape_gradient_end()}
						value={sharedValue(items, (item) => item.gradientEndColor ?? '#fb7185') ?? '#fb7185'}
						disabled={locked}
						oncommit={(next) => commit({ gradientEndColor: next })}
					/>
					<NumberControl
						label={m.video_editor_shape_gradient_angle()}
						disabled={locked}
						value={sharedNumber(items, (item) => item.gradientAngle ?? 0)}
						defaultValue={0}
						min={-360}
						max={360}
						step={1}
						unit="°"
						{...gestures.gradientAngle}
					/>
					<button
						type="button"
						class="self-end rounded px-1.5 py-0.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
						disabled={locked}
						onclick={swapGradient}>{m.video_editor_shape_gradient_swap()}</button
					>
				{:else}
					<ColorRow
						label={m.video_editor_shape_fill()}
						value={sharedValue(items, (item) => item.fillColor ?? '#f97316') ?? '#f97316'}
						disabled={locked}
						oncommit={(next) => commit({ fillColor: next })}
					/>
				{/if}
			{/if}
			<SwitchRow
				label={m.video_editor_shape_stroke_enabled()}
				checked={strokeEnabled}
				disabled={locked}
				onchange={(next) => commit({ strokeEnabled: next })}
			/>
			{#if strokeEnabled !== false}
				<ColorRow
					label={m.video_editor_shape_stroke()}
					value={sharedValue(items, (item) => item.strokeColor ?? '#ffffff') ?? '#ffffff'}
					disabled={locked}
					oncommit={(next) => commit({ strokeColor: next })}
				/>
				<NumberControl
					label={m.video_editor_shape_stroke_width()}
					disabled={locked}
					value={sharedNumber(items, (item) => view(item).strokeWidth ?? 8, 0.01)}
					defaultValue={8}
					min={0}
					max={100}
					step={1}
					unit="px"
					{...gestures.strokeWidth}
				/>
				<SegmentedRow
					label={m.video_editor_shape_line_cap()}
					value={sharedValue(items, (item) => item.strokeLineCap ?? 'butt')}
					disabled={locked}
					options={[
						{ value: 'butt', label: m.video_editor_shape_line_cap_butt() },
						{ value: 'round', label: m.video_editor_shape_line_cap_round() },
						{ value: 'square', label: m.video_editor_shape_line_cap_square() }
					]}
					onchange={(next) => commit({ strokeLineCap: next })}
				/>
				<SegmentedRow
					label={m.video_editor_shape_line_join()}
					value={lineJoin}
					disabled={locked}
					options={[
						{ value: 'miter', label: m.video_editor_shape_line_join_miter() },
						{ value: 'round', label: m.video_editor_shape_line_join_round() },
						{ value: 'bevel', label: m.video_editor_shape_line_join_bevel() }
					]}
					onchange={(next) => commit({ strokeLineJoin: next })}
				/>
				{#if lineJoin === 'miter'}
					<NumberControl
						label={m.video_editor_shape_miter_limit()}
						disabled={locked}
						value={sharedNumber(items, (item) => item.strokeMiterLimit ?? 4)}
						defaultValue={4}
						min={1}
						max={100}
						step={0.5}
						slider={false}
						{...gestures.strokeMiterLimit}
					/>
				{/if}
				<Disclosure label={m.video_editor_shape_trim_and_taper()} open={strokeShaped}>
					<div class="flex flex-col">
						{@render numbers(TRIM)}
						{@render numbers(TAPER)}
					</div>
				</Disclosure>
			{/if}
		{/if}
		{#if shapeType && RADIUS_SHAPES.has(shapeType)}
			<NumberControl
				label={m.video_editor_corner_radius()}
				disabled={locked}
				value={sharedNumber(items, (item) => item.shapeCornerRadius ?? 0)}
				defaultValue={0}
				min={0}
				max={500}
				step={1}
				unit="px"
				{...gestures.shapeCornerRadius}
			/>
		{/if}
		{#if shapeType === 'triangle'}
			<SelectRow
				label={m.video_editor_shape_direction()}
				value={sharedValue(items, (item) => item.shapeDirection ?? 'up')}
				disabled={locked}
				options={[
					{ value: 'up', label: m.video_editor_shape_direction_up() },
					{ value: 'down', label: m.video_editor_shape_direction_down() },
					{ value: 'left', label: m.video_editor_shape_direction_left() },
					{ value: 'right', label: m.video_editor_shape_direction_right() }
				]}
				onchange={(next) =>
					commit({ shapeDirection: next as NonNullable<TimelineItem['shapeDirection']> })}
			/>
		{/if}
		{#if shapeType === 'star' || shapeType === 'polygon'}
			<NumberControl
				label={m.video_editor_shape_points()}
				disabled={locked}
				value={sharedNumber(
					items,
					(item) => item.shapePoints ?? (item.shapeType === 'star' ? 5 : 6)
				)}
				min={3}
				max={24}
				step={1}
				{...gestures.shapePoints}
			/>
		{/if}
		{#if shapeType === 'star'}
			<NumberControl
				label={m.video_editor_shape_inner_radius()}
				disabled={locked}
				value={sharedNumber(items, (item) => item.shapeInnerRadius ?? 0.5)}
				defaultValue={0.5}
				min={0.05}
				max={0.95}
				step={0.01}
				displayScale={100}
				unit="%"
				{...gestures.shapeInnerRadius}
			/>
		{/if}
	</div>
</Section>
