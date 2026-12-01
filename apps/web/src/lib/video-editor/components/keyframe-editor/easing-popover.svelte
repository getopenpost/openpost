<script lang="ts">
	/**
	 * Easing picker: the twelve named curves as a 4x3 thumbnail grid, an
	 * In / Out / Both filter, an inline custom bezier and saved curves.
	 * Portalled with collision flipping; Esc closes and focus returns to the
	 * anchor. Every choice applies to all targeted segments at once.
	 */
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { ScrubField } from '#lib/components/editor-density/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type {
		BezierControlPoints,
		EasingConfig,
		EasingType
	} from '#lib/video-editor/project/types.ts';
	import { DEFAULT_BEZIER_POINTS } from '#lib/video-editor/project/types.ts';
	import {
		clampBezierValue,
		NAMED_EASINGS,
		namedEasingBezier,
		namedEasingForBezier,
		type EasingDirection
	} from '#lib/video-editor/timeline/easing.ts';
	import {
		easingConfigFromPreset,
		loadCustomEasingPresets,
		presetFromEasing,
		saveCustomEasingPresets,
		suggestedCustomPresetName,
		upsertCustomEasingPreset,
		type CustomEasingPreset
	} from '#lib/video-editor/timeline/custom-easing-presets.ts';
	import EasingCurve from './easing-curve.svelte';
	import { easingHint, easingLabel } from './easing-labels';

	let {
		anchor,
		easing,
		config = null,
		segmentCount,
		onapply,
		onclose
	}: {
		anchor: Element;
		/** Current easing of the segment the popover opened from. */
		easing: EasingType;
		config?: EasingConfig | null;
		/** How many segments a choice changes. */
		segmentCount: number;
		onapply: (easing: EasingType, config?: EasingConfig) => void;
		onclose: () => void;
	} = $props();

	type Filter = 'all' | EasingDirection;
	const BEZIER_KEYS = ['x1', 'y1', 'x2', 'y2'] as const;
	const PLOT = 112;

	let filter = $state<Filter>('all');
	let customToggled = $state<boolean | null>(null);
	const customOpen = $derived(customToggled ?? easing === 'cubic-bezier');
	let saved = $state.raw<CustomEasingPreset[]>(loadCustomEasingPresets());
	let saveName = $state('');
	// Handle drag preview; null outside a gesture.
	let draftBezier = $state.raw<BezierControlPoints | null>(null);
	let plot = $state<SVGSVGElement | null>(null);

	const tiles = $derived.by(() => {
		const active = filter;
		if (active === 'all') return NAMED_EASINGS;
		return NAMED_EASINGS.filter((entry) => entry.directions.includes(active));
	});
	const currentBezier = $derived<BezierControlPoints>(
		easing === 'cubic-bezier'
			? (config?.bezier ?? DEFAULT_BEZIER_POINTS)
			: (namedEasingBezier(easing) ?? DEFAULT_BEZIER_POINTS)
	);
	const bezier = $derived(draftBezier ?? currentBezier);
	const geometry = $derived({
		start: plotPoint(0, 0),
		end: plotPoint(1, 1),
		h1: plotPoint(bezier.x1, bezier.y1),
		h2: plotPoint(bezier.x2, bezier.y2)
	});
	const filterOptions = $derived([
		{ value: 'all' as const, label: m.video_editor_easing_filter_all() },
		{ value: 'in' as const, label: m.video_editor_easing_filter_in() },
		{ value: 'out' as const, label: m.video_editor_easing_filter_out() },
		{ value: 'both' as const, label: m.video_editor_easing_filter_both() }
	]);

	function applyBezier(points: BezierControlPoints): void {
		// A bezier that matches a named curve is that curve.
		const named = namedEasingForBezier(points);
		if (named) onapply(named);
		else onapply('cubic-bezier', { type: 'cubic-bezier', bezier: { ...points } });
	}

	function setBezierField(key: keyof BezierControlPoints, value: number): void {
		applyBezier({ ...bezier, [key]: clampBezierValue(key, value) });
	}

	function plotPoint(x: number, y: number) {
		// y spans -0.5..1.5 so overshooting handles stay grabbable.
		return { x: x * PLOT, y: PLOT - ((y + 0.5) / 2) * PLOT };
	}

	function startHandleDrag(handle: 1 | 2, event: PointerEvent): void {
		if (event.button !== 0 || !plot) return;
		event.preventDefault();
		const target = event.currentTarget;
		if (target instanceof Element) target.setPointerCapture(event.pointerId);
		const rect = plot.getBoundingClientRect();
		const move = (moveEvent: PointerEvent) => {
			const x = clampBezierValue(
				handle === 1 ? 'x1' : 'x2',
				(moveEvent.clientX - rect.left) / rect.width
			);
			const y = clampBezierValue(
				handle === 1 ? 'y1' : 'y2',
				(1 - (moveEvent.clientY - rect.top) / rect.height) * 2 - 0.5
			);
			const rounded = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
			draftBezier =
				handle === 1
					? { ...bezier, x1: rounded.x, y1: rounded.y }
					: { ...bezier, x2: rounded.x, y2: rounded.y };
		};
		const end = () => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', end);
			window.removeEventListener('pointercancel', end);
			const committed = draftBezier;
			draftBezier = null;
			if (committed) applyBezier(committed);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', end);
		window.addEventListener('pointercancel', end);
	}

	function saveCurrent(): void {
		const preset = presetFromEasing(saveName || suggestedCustomPresetName(saved), {
			type: 'cubic-bezier',
			bezier
		});
		if (!preset) return;
		const next = upsertCustomEasingPreset(saved, preset);
		if (saveCustomEasingPresets(next)) saved = next;
		saveName = '';
	}

	function deleteSaved(name: string): void {
		const next = saved.filter((preset) => preset.name !== name);
		if (saveCustomEasingPresets(next)) saved = next;
	}

	function applySaved(preset: CustomEasingPreset): void {
		const presetConfig = easingConfigFromPreset(preset);
		onapply(presetConfig.type, presetConfig);
	}

	function isActiveSaved(preset: CustomEasingPreset): boolean {
		if (preset.type === 'Easing') {
			return (
				easing === 'cubic-bezier' &&
				BEZIER_KEYS.every((key) => config?.bezier?.[key] === preset.bezier[key])
			);
		}
		return (
			easing === 'spring' &&
			config?.spring?.tension === preset.spring.tension &&
			config.spring.friction === preset.spring.friction &&
			config.spring.mass === preset.spring.mass
		);
	}
</script>

{#snippet plotLines()}
	{@const { start, end, h1, h2 } = geometry}
	<line
		x1={start.x}
		y1={start.y}
		x2={end.x}
		y2={start.y}
		class="stroke-[var(--video-editor-grid)]"
	/>
	<line
		x1={start.x}
		y1={end.y}
		x2={end.x}
		y2={end.y}
		class="stroke-[var(--video-editor-grid)]"
		stroke-dasharray="2 2"
	/>
	<path
		d="M{start.x},{start.y} C{h1.x},{h1.y} {h2.x},{h2.y} {end.x},{end.y}"
		fill="none"
		class="stroke-[var(--video-editor-curve)]"
		stroke-width="2"
	/>
	<line
		x1={start.x}
		y1={start.y}
		x2={h1.x}
		y2={h1.y}
		class="stroke-[var(--video-editor-handle)]"
		stroke-width="1"
	/>
	<line
		x1={end.x}
		y1={end.y}
		x2={h2.x}
		y2={h2.y}
		class="stroke-[var(--video-editor-handle)]"
		stroke-width="1"
	/>
{/snippet}

<Popover.Root
	open
	onOpenChange={(open) => {
		if (!open) onclose();
	}}
>
	<Popover.Content
		customAnchor={anchor as HTMLElement}
		side="bottom"
		align="start"
		sideOffset={4}
		collisionPadding={8}
		class="video-editor-theme editor-density w-[25rem] rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-0 text-[var(--video-editor-text)] shadow-lg"
		data-easing-popover
		onInteractOutside={(event) => {
			if (event.target instanceof Node && anchor.contains(event.target)) event.preventDefault();
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			if (anchor instanceof HTMLElement || anchor instanceof SVGElement) anchor.focus();
		}}
	>
		<div class="flex items-center gap-2 border-b border-[var(--video-editor-border)] px-3 py-2">
			<span class="min-w-0 flex-1 truncate text-[13px] font-medium">
				{segmentCount > 1
					? m.video_editor_easing_title_count({ count: segmentCount })
					: m.video_editor_easing_title()}
			</span>
			<SegmentedControl
				label={m.video_editor_easing_filter()}
				value={filter}
				options={filterOptions}
				fill={false}
				onchange={(value) => (filter = value)}
			/>
		</div>
		<div
			class="grid grid-cols-4 gap-1 p-2"
			role="listbox"
			aria-label={m.video_editor_easing_title()}
		>
			{#each tiles as entry (entry.id)}
				<Tip label={easingLabel(entry.id)} hint={easingHint(entry.id)} side="top">
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							role="option"
							aria-selected={easing === entry.id}
							class="easing-tile"
							data-family={entry.family}
							data-easing-option={entry.id}
							onclick={() => onapply(entry.id)}
						>
							<EasingCurve easing={entry.id} width={52} height={32} class="easing-tile-curve" />
							<span class="w-full truncate text-center text-[11px] leading-tight">
								{easingLabel(entry.id)}
							</span>
						</button>
					{/snippet}
				</Tip>
			{/each}
		</div>
		<div class="border-t border-[var(--video-editor-border)]">
			<button
				type="button"
				class="flex h-8 w-full items-center gap-2 px-3 text-start text-[12px] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--video-editor-focus)]"
				aria-expanded={customOpen}
				data-easing-custom-toggle
				onclick={() => (customToggled = !customOpen)}
			>
				<ThemeIcon
					role={customOpen ? 'chevron-down' : 'chevron-right'}
					class="size-3.5 text-[var(--video-editor-muted)]"
				/>
				<span class="flex-1">{m.video_editor_easing_custom_curve()}</span>
				{#if easing === 'cubic-bezier'}
					<span class="size-1.5 rounded-full bg-[var(--video-editor-accent)]" aria-hidden="true"
					></span>
				{/if}
			</button>
			{#if customOpen}
				<div class="flex gap-3 px-3 pb-3" data-easing-custom>
					<svg
						bind:this={plot}
						class="shrink-0 touch-none rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-graph-bg)]"
						width={PLOT}
						height={PLOT}
						viewBox="0 0 {PLOT} {PLOT}"
						role="img"
						aria-label={m.video_editor_easing_custom_curve()}
					>
						{@render plotLines()}
						<!-- Pointer-only drag handles: the X1, Y1, X2, Y2 fields beside the plot are the keyboard path. -->
						<!-- svelte-ignore a11y_no_static_element_interactions -->
						<circle
							cx={geometry.h1.x}
							cy={geometry.h1.y}
							r="5"
							class="cursor-grab fill-[var(--video-editor-panel)] stroke-[var(--video-editor-curve)]"
							stroke-width="2"
							data-easing-handle="1"
							onpointerdown={(event) => startHandleDrag(1, event)}
						/>
						<!-- svelte-ignore a11y_no_static_element_interactions -->
						<circle
							cx={geometry.h2.x}
							cy={geometry.h2.y}
							r="5"
							class="cursor-grab fill-[var(--video-editor-panel)] stroke-[var(--video-editor-curve)]"
							stroke-width="2"
							data-easing-handle="2"
							onpointerdown={(event) => startHandleDrag(2, event)}
						/>
					</svg>
					<div class="grid min-w-0 flex-1 grid-cols-2 content-start gap-1.5">
						{#each BEZIER_KEYS as key (key)}
							<ScrubField
								boxed
								prefix={key.toUpperCase()}
								ariaLabel={m.video_editor_easing_bezier_field({ field: key.toUpperCase() })}
								value={bezier[key]}
								step={0.01}
								precision={2}
								min={key === 'x1' || key === 'x2' ? 0 : -2}
								max={key === 'x1' || key === 'x2' ? 1 : 3}
								onValueCommit={(value) => setBezierField(key, value)}
							/>
						{/each}
						<div class="col-span-2 mt-1 flex gap-1">
							<Input
								class="h-7 min-w-0 flex-1 rounded border-[var(--video-editor-border)] bg-[var(--video-editor-field)] px-2 py-0 text-[12px] text-[var(--video-editor-field-text)] shadow-none focus-visible:border-[var(--video-editor-focus-border)] focus-visible:ring-0 md:text-[12px]"
								placeholder={suggestedCustomPresetName(saved)}
								aria-label={m.video_editor_easing_save_name()}
								bind:value={saveName}
								onkeydown={(event) => {
									if (event.key === 'Enter') saveCurrent();
								}}
							/>
							<button
								type="button"
								class="h-7 shrink-0 rounded border border-[var(--video-editor-border)] px-2 text-[12px] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
								onclick={saveCurrent}>{m.video_editor_easing_save()}</button
							>
						</div>
					</div>
				</div>
			{/if}
		</div>
		{#if saved.length > 0}
			<div class="border-t border-[var(--video-editor-border)] px-2 pt-1.5 pb-2" data-easing-saved>
				<p class="px-1 pb-1 text-[12px] text-[var(--video-editor-muted)]">
					{m.video_editor_easing_saved()}
				</p>
				<div class="flex flex-wrap gap-1">
					{#each saved as preset (preset.name)}
						<div class="saved-chip" data-active={isActiveSaved(preset)}>
							<Tip label={preset.name}>
								{#snippet trigger(props)}
									<button
										{...props}
										type="button"
										class="flex min-w-0 items-center gap-1.5 ps-1.5 pe-1"
										onclick={() => applySaved(preset)}
									>
										<EasingCurve
											easing={preset.type === 'Spring' ? 'spring' : 'cubic-bezier'}
											config={easingConfigFromPreset(preset)}
											width={26}
											height={18}
										/>
										<span class="max-w-24 truncate text-[12px]">{preset.name}</span>
									</button>
								{/snippet}
							</Tip>
							<Tip label={m.video_editor_easing_delete_saved({ name: preset.name })}>
								{#snippet trigger(props)}
									<button
										{...props}
										type="button"
										class="grid size-6 place-items-center rounded text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)]"
										aria-label={m.video_editor_easing_delete_saved({ name: preset.name })}
										onclick={() => deleteSaved(preset.name)}
									>
										<ThemeIcon role="close" class="size-3" />
									</button>
								{/snippet}
							</Tip>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	</Popover.Content>
</Popover.Root>

<style>
	.easing-tile {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.125rem;
		border-radius: 0.375rem;
		border: 1px solid transparent;
		padding: 0.375rem 0.25rem 0.25rem;
		color: var(--video-editor-text);
	}
	.easing-tile :global(.easing-tile-curve) {
		color: var(--video-editor-muted);
	}
	.easing-tile[data-family='spring'] :global(.easing-tile-curve) {
		color: var(--video-editor-easing-spring);
	}
	.easing-tile[data-family='ease'] :global(.easing-tile-curve) {
		color: var(--video-editor-easing-ease);
	}
	.easing-tile:hover {
		background: var(--video-editor-control-hover);
	}
	.easing-tile:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -2px;
	}
	.easing-tile[aria-selected='true'] {
		border-color: var(--video-editor-accent);
		background: var(--video-editor-accent-soft);
	}
	.saved-chip {
		display: inline-flex;
		align-items: center;
		height: 1.75rem;
		border-radius: 0.375rem;
		border: 1px solid var(--video-editor-border);
		color: var(--video-editor-text);
	}
	.saved-chip[data-active='true'] {
		border-color: var(--video-editor-accent);
		background: var(--video-editor-accent-soft);
	}
</style>
