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
	import { editorCommands } from '../../commands/registry.ts';
	import { timelineStore } from '../../timeline/stores/timeline-store.svelte.ts';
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
		{ value: 'arrow', label: m.video_editor_transition_shape_arrow() },
		{ value: 'highlight', label: m.demo_highlight() },
		{ value: 'spotlight', label: m.demo_spotlight() },
		{ value: 'rectangle', label: m.common_rectangle() },
		{ value: 'circle', label: m.common_circle() },
		{ value: 'ellipse', label: m.common_ellipse() },
		{ value: 'triangle', label: m.video_editor_shape_primitive_triangle() },
		{ value: 'star', label: m.video_editor_shape_primitive_star() },
		{ value: 'polygon', label: m.video_editor_shape_primitive_polygon() },
		{ value: 'heart', label: m.video_editor_shape_primitive_heart() },
		{ value: 'path', label: m.video_editor_path_pen_mode() }
	];
	const RADIUS_SHAPES = new Set([
		'highlight',
		'spotlight',
		'rectangle',
		'triangle',
		'star',
		'polygon'
	]);

	const locked = $derived(targetsLocked(items));
	const resolved = $derived(resolveInActiveSequence(items));
	const view = (item: TimelineItem) => resolved.get(item.id) ?? item;
	const shapeType = $derived(sharedValue(items, (item) => item.shapeType ?? 'rectangle'));
	const callout = $derived(
		items.length === 1 && ['arrow', 'highlight', 'spotlight'].includes(shapeType ?? '')
			? items[0]
			: undefined
	);
	const screens = $derived(
		callout
			? timelineStore.items.filter(
					(i) =>
						i.type === 'video' &&
						i.demo?.role !== 'camera' &&
						i.from < callout.from + callout.durationInFrames &&
						callout.from < i.from + i.durationInFrames
				)
			: []
	);
	function attach(screenItemId: string) {
		if (!callout) return;
		const region = callout.callout?.region ?? { x: 0.35, y: 0.35, width: 0.3, height: 0.3 };
		void editorCommands.invoke('callout.set', {
			itemId: callout.id,
			attachment: screenItemId ? { screenItemId, region } : null
		});
	}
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

<Section id="inspector.shape" label={m.image_editor_shape_kind()} {defaultOpen}>
	<div class="flex flex-col px-2.5">
		<SelectRow
			label={m.video_editor_shape_kind()}
			value={shapeType}
			options={SHAPES}
			disabled={locked || topologyLocked}
			tooltip={topologyLocked ? m.video_editor_path_topology_locked() : undefined}
			onchange={(next) => {
				const shapeType = SHAPES.find((s) => s.value === next)?.value;
				if (!shapeType) return;
				if (shapeType === 'highlight')
					commit({ shapeType, fillEnabled: false, strokeEnabled: true });
				else if (callout)
					commit({
						shapeType,
						callout: undefined,
						fillEnabled: shapeType !== 'path',
						strokeEnabled: shapeType === 'path'
					});
				else commit({ shapeType });
			}}
		/>
		{#if callout && (screens.length || callout.callout)}
			<SelectRow
				label={m.demo_attach()}
				value={callout.callout?.screenItemId ?? 'none'}
				options={[
					{ value: 'none', label: m.common_none() },
					...screens.map((i) => ({ value: i.id, label: i.label }))
				]}
				disabled={locked}
				onchange={(id) => attach(id === 'none' ? '' : id)}
			/>
			{#if callout.callout}
				{@const attachment = callout.callout}
				{@const r = attachment.region}
				{#each ['x', 'y', 'width', 'height'] as key (key)}
					<NumberControl
						label={key === 'width'
							? m.image_editor_width()
							: key === 'height'
								? m.common_height()
								: key.toUpperCase()}
						disabled={locked}
						value={key === 'x' ? r.x : key === 'y' ? r.y : key === 'width' ? r.width : r.height}
						min={key === 'x' || key === 'y' ? 0 : 0.01}
						max={1 - (key === 'x' ? r.width : key === 'y' ? r.height : key === 'width' ? r.x : r.y)}
						step={0.001}
						unit="%"
						displayScale={100}
						oncommit={(n) =>
							editorCommands.invoke('callout.set', {
								itemId: callout?.id,
								attachment: { ...attachment, region: { ...r, [key]: n } }
							})}
					/>
				{/each}
				{#if shapeType === 'spotlight'}<SwitchRow
						label={m.common_ellipse()}
						checked={!!attachment.ellipse}
						disabled={locked}
						onchange={(ellipse) =>
							editorCommands.invoke('callout.set', {
								itemId: callout?.id,
								attachment: { ...attachment, ellipse }
							})}
					/>{/if}
			{/if}
		{/if}
		{#if !isMask && shapeType === 'highlight'}
			<ColorRow
				label={m.demo_highlight()}
				value={sharedValue(items, (i) => i.strokeColor ?? '#f97316') ?? '#f97316'}
				disabled={locked}
				oncommit={(strokeColor) => commit({ strokeColor })}
			/>
			<NumberControl
				label={m.image_editor_width()}
				value={sharedNumber(items, (i) => i.strokeWidth ?? 5)}
				min={1}
				max={100}
				unit="px"
				disabled={locked}
				{...gestures.strokeWidth}
			/>
		{:else if !isMask && shapeType !== 'spotlight'}
			<SwitchRow
				label={m.image_editor_fill()}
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
						label={m.common_start_color()}
						value={sharedValue(
							items,
							(item) => item.gradientStartColor ?? item.fillColor ?? '#f97316'
						) ?? '#f97316'}
						disabled={locked}
						oncommit={(next) => commit({ gradientStartColor: next })}
					/>
					<ColorRow
						label={m.common_end_color()}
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
						label={m.video_editor_template_field_fill_color()}
						value={sharedValue(items, (item) => item.fillColor ?? '#f97316') ?? '#f97316'}
						disabled={locked}
						oncommit={(next) => commit({ fillColor: next })}
					/>
				{/if}
			{/if}
			<SwitchRow
				label={m.common_stroke()}
				checked={strokeEnabled}
				disabled={locked}
				onchange={(next) => commit({ strokeEnabled: next })}
			/>
			{#if strokeEnabled !== false}
				<ColorRow
					label={m.common_border_color()}
					value={sharedValue(items, (item) => item.strokeColor ?? '#ffffff') ?? '#ffffff'}
					disabled={locked}
					oncommit={(next) => commit({ strokeColor: next })}
				/>
				<NumberControl
					label={m.common_border_width()}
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
						{ value: 'round', label: m.common_round() },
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
						{ value: 'round', label: m.common_round() },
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
				label={m.common_corner_radius()}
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
					{ value: 'up', label: m.video_editor_gpu_option_up() },
					{ value: 'down', label: m.video_editor_gpu_option_down() },
					{ value: 'left', label: m.video_editor_gpu_option_left() },
					{ value: 'right', label: m.video_editor_gpu_option_right() }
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
