<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { Tip } from '@openpost/ui/components/tooltip';
	import EditorColorWheel from '#lib/components/editor-color-wheel.svelte';
	import EditorColorCurves from '#lib/components/editor-color-curves.svelte';
	import EditorColorScopes from '#lib/components/editor-color-scopes.svelte';
	import { EDITOR_COLOR_WHEELS } from '#lib/editor-color-grade/controls.ts';
	import {
		defaultEditorColorWheels,
		hasEditorColorGrade,
		type EditorColorWheels,
		type EditorColorCurves as ColorCurveValues
	} from '#lib/editor-color-grade/model.ts';
	import { onDestroy } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Tabs from '@openpost/ui/components/tabs';
	import { EditorTabs } from '#lib/components/editor-density/index.ts';
	import { SliderRow } from '#lib/components/editor-density/index.ts';
	import EditorColorComparison from '#lib/components/editor-color-comparison.svelte';
	import {
		EDITOR_COLOR_GRADE_PRESETS,
		editorColorGradePresetLabel
	} from '#lib/editor-color-grade/presets.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		IMAGE_COLOR_GRADE_VERSION,
		defaultEditorColorGradeAdjustments
	} from '#lib/editor-color-grade/model.ts';
	import { defaultImageAdjustments } from '../document';
	import { imageEditorMixedValue, useImageEditor } from '../editor.svelte';
	import type { ImageEditorImageAdjustments } from '../types';
	import {
		EDITOR_COLOR_ADJUSTMENT_GROUPS,
		EDITOR_COLOR_ADJUSTMENT_KEYS,
		EDITOR_COLOR_ADJUSTMENT_RANGES,
		type EditorColorComparisonMode
	} from '#lib/editor-color-grade/controls.ts';

	type ColorScope = 'layer' | 'page';
	type AdjustmentControl = readonly [
		string,
		Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		number,
		number
	];

	const editor = useImageEditor();
	if (editor.colorWorkspaceScope === null) {
		editor.colorWorkspaceScope = editor.selectedLayers.some(
			(layer) => layer.type === 'image' && layer.image
		)
			? 'layer'
			: 'page';
	}
	const scope = $derived(editor.colorWorkspaceScope);
	let toolScroller = $state<HTMLDivElement>();
	$effect(() => {
		// Start each chosen tool at its first control in both responsive panels.
		if (editor.colorWorkspaceTool && toolScroller) toolScroller.scrollTop = 0;
	});
	function commitActiveColorGesture(): void {
		editor.commitImageAdjustmentGesture();
		editor.commitPageColorGradeGesture();
	}

	let previousColorTool = editor.colorWorkspaceTool;
	$effect(() => {
		const currentTool = editor.colorWorkspaceTool;
		if (currentTool !== previousColorTool) {
			previousColorTool = currentTool;
			if (editor.colorPreviewActive) commitActiveColorGesture();
		}
	});

	$effect(() => {
		editor.colorScopesActive = editor.colorWorkspaceTool === 'scopes';
		return () => {
			editor.colorScopesActive = false;
		};
	});
	const tools = $derived([
		{ id: 'adjustments', label: m.image_editor_color_adjust() },
		{ id: 'curves', label: m['video_editor_color_tab_curves']() },
		{ id: 'wheels', label: m.image_editor_color_wheels() },
		{ id: 'scopes', label: m.video_editor_scopes() }
	]);
	const imageAdjustmentKeys = [...EDITOR_COLOR_ADJUSTMENT_KEYS, 'blur'] satisfies Array<
		Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>
	>;
	function adjustmentLabel(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>
	): string {
		if (key === 'brightness') return m.common_brightness();
		if (key === 'exposure') return m.common_exposure();
		if (key === 'contrast') return m.common_contrast();
		if (key === 'highlights') return m.common_highlights();
		if (key === 'shadows') return m.common_shadows();
		if (key === 'temperature') return m.common_temperature();
		if (key === 'tint') return m.common_tint();
		if (key === 'vibrance') return m.common_vibrance();
		if (key === 'saturation') return m.common_saturation();
		if (key === 'hue') return m.common_hue();
		return m.common_blur();
	}
	const adjustmentGroups: Array<{
		label: string;
		controls: AdjustmentControl[];
		pageSupported: boolean;
	}> = [
		...EDITOR_COLOR_ADJUSTMENT_GROUPS.map((group) => ({
			label: group.id === 'tone' ? m.image_editor_tone() : m.image_editor_color(),
			pageSupported: true,
			controls: group.keys.map((key): AdjustmentControl => [
				adjustmentLabel(key),
				key,
				EDITOR_COLOR_ADJUSTMENT_RANGES[key].min,
				EDITOR_COLOR_ADJUSTMENT_RANGES[key].max
			])
		})),
		{
			label: m.image_editor_detail(),
			pageSupported: false,
			controls: [[m.common_blur(), 'blur', 0, 1]]
		}
	];

	const selectedImageLayers = $derived(
		editor.selectedLayers.filter(
			(layer) => layer.type === 'image' && layer.image && !editor.isLayerLocked(layer.id)
		)
	);
	const pageImageLayers = $derived(
		(editor.activePage?.layers ?? []).filter(
			(layer) => layer.type === 'image' && layer.image && !editor.isLayerLocked(layer.id)
		)
	);
	const targetLayers = $derived(scope === 'page' ? pageImageLayers : selectedImageLayers);
	const targetLayerIDs = $derived(targetLayers.map((layer) => layer.id));
	const activePage = $derived(editor.activePage);
	const targetCount = $derived(scope === 'page' ? (activePage ? 1 : 0) : targetLayers.length);
	const visibleAdjustmentGroups = $derived(
		adjustmentGroups.filter((group) => scope === 'layer' || group.pageSupported)
	);
	const activePresetID = $derived(
		EDITOR_COLOR_GRADE_PRESETS.find((preset) => presetIsActive(preset.adjustments))?.id ?? ''
	);
	const hasGrade = $derived(
		scope === 'page'
			? hasEditorColorGrade(activePage?.color_grade)
			: targetLayers.some((layer) => hasEditorColorGrade(layer.image?.adjustments))
	);
	const grade = $derived(
		scope === 'page' ? activePage?.color_grade : targetLayers[0]?.image?.adjustments
	);
	/** Tonal names people know; the grading term stays available as a tooltip. */
	const wheelLabels = $derived({
		lift: m.common_shadows(),
		gamma: m.image_editor_midtones(),
		gain: m.common_highlights(),
		offset: m.image_editor_overall()
	});
	const wheelTechnicalLabels = $derived({
		lift: m.video_editor_gpu_param_lift(),
		gamma: m.video_editor_gpu_param_gamma(),
		gain: m.video_editor_gpu_param_gain(),
		offset: m.video_editor_gpu_param_offset()
	});
	const wheels = $derived(grade?.wheels ?? defaultEditorColorWheels());
	const curves = $derived({
		enabled: editor.canEdit,
		id: `${scope}:${scope === 'page' ? activePage?.id : targetLayerIDs.join(',')}`,
		params: { ...grade?.curves }
	});
	function previewTools(
		key: 'wheels' | 'curves',
		updates: Partial<EditorColorWheels> | ColorCurveValues
	) {
		setComparison('after');
		const value =
			key === 'curves'
				? Object.fromEntries(
						Object.entries(updates).filter(([name]) =>
							['masterPoints', 'redPoints', 'greenPoints', 'bluePoints'].includes(name)
						)
					)
				: updates;
		if (scope === 'page') {
			if (!activePage) return;
			if (key === 'wheels')
				editor.previewPageColorGrade(activePage.id, 'wheels', { ...wheels, ...value });
			else editor.previewPageColorGrade(activePage.id, 'curves', { ...grade?.curves, ...value });
		} else editor.previewImageColorTools(targetLayerIDs, key, value);
	}
	function finishTools() {
		if (scope === 'page') editor.commitPageColorGradeGesture();
		else editor.commitImageAdjustmentGesture();
	}
	function cancelTools() {
		if (scope === 'page') editor.cancelPageColorGradeGesture();
		else editor.cancelImageAdjustmentGesture();
	}
	function wheelMixed(hue: keyof EditorColorWheels, amount: keyof EditorColorWheels) {
		return (
			scope === 'layer' &&
			targetLayers.some((layer) => {
				const other = layer.image?.adjustments.wheels ?? defaultEditorColorWheels();
				return other[hue] !== wheels[hue] || other[amount] !== wheels[amount];
			})
		);
	}

	$effect(() => {
		if (!editor.colorComparisonBefore) return;
		if (!hasGrade) {
			setComparison('after');
			return;
		}
		editor.colorComparisonPage = scope === 'page';
		editor.colorComparisonLayerIDs = scope === 'layer' ? [...targetLayerIDs] : [];
	});

	onDestroy(() => {
		commitActiveColorGesture();
	});

	function adjustmentValue(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>
	): number | null {
		if (scope === 'page') {
			if (key === 'blur') return 0;
			return activePage?.color_grade?.[key] ?? 0;
		}
		const mixed = imageEditorMixedValue(
			targetLayers.map((layer) => layer.image?.adjustments[key] ?? 0)
		);
		return mixed.mixed ? null : (mixed.value ?? 0);
	}

	function previewAdjustment(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		value: number
	): void {
		setComparison('after');
		if (scope === 'page') {
			if (key !== 'blur' && activePage) editor.previewPageColorGrade(activePage.id, key, value);
			return;
		}
		editor.previewImageAdjustment(targetLayerIDs, key, value);
	}

	function commitAdjustment(
		key: Exclude<keyof ImageEditorImageAdjustments, 'wheels' | 'curves'>,
		value: number
	): void {
		previewAdjustment(key, value);
		if (scope === 'page') editor.commitPageColorGradeGesture();
		else editor.commitImageAdjustmentGesture();
	}

	function applyPreset(adjustments: Partial<ImageEditorImageAdjustments>): void {
		setComparison('after');
		if (scope === 'page') {
			if (!activePage) return;
			editor.mutate(m.image_editor_adjustments(), (document) => {
				const page = document.pages.find((candidate) => candidate.id === activePage.id);
				if (!page) return;
				page.color_grade_version = IMAGE_COLOR_GRADE_VERSION;
				page.color_grade = { ...defaultEditorColorGradeAdjustments(), ...adjustments };
			});
			return;
		}
		const ids = new Set(targetLayerIDs);
		if (ids.size === 0) return;
		editor.mutate(m.image_editor_adjustments(), (document) => {
			for (const page of document.pages) {
				for (const layer of page.layers) {
					if (!ids.has(layer.id) || editor.isLayerLocked(layer.id) || !layer.image) continue;
					layer.image.color_grade_version = IMAGE_COLOR_GRADE_VERSION;
					layer.image.adjustments = { ...defaultImageAdjustments(), ...adjustments };
				}
			}
		});
	}

	function presetIsActive(adjustments: Partial<ImageEditorImageAdjustments>): boolean {
		if (grade?.wheels || grade?.curves) return false;
		const target = {
			...(scope === 'page' ? defaultEditorColorGradeAdjustments() : defaultImageAdjustments()),
			...adjustments
		};
		if (scope === 'page') {
			if (!activePage) return false;
			return imageAdjustmentKeys
				.filter((key) => key !== 'blur')
				.every(
					(key) => Math.abs((activePage.color_grade?.[key] ?? 0) - (target[key] ?? 0)) < 0.001
				);
		}
		if (targetLayers.length === 0) return false;
		return targetLayers.every(
			(layer) =>
				!layer.image?.adjustments.wheels &&
				!layer.image?.adjustments.curves &&
				imageAdjustmentKeys.every(
					(key) => Math.abs((layer.image?.adjustments[key] ?? 0) - (target[key] ?? 0)) < 0.001
				)
		);
	}

	function setScope(next: ColorScope): void {
		editor.commitImageAdjustmentGesture();
		editor.commitPageColorGradeGesture();
		setComparison('after');
		editor.colorWorkspaceScope = next;
	}

	function setComparison(mode: EditorColorComparisonMode): void {
		const comparingBefore = mode === 'before';
		editor.colorComparisonBefore = comparingBefore;
		editor.colorComparisonPage = comparingBefore && scope === 'page';
		editor.colorComparisonLayerIDs =
			comparingBefore && scope === 'layer' ? [...targetLayerIDs] : [];
	}
</script>

<svelte:window onblur={commitActiveColorGesture} />
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) commitActiveColorGesture();
	}}
/>

<EditorTabs
	bind:value={editor.colorWorkspaceTool}
	class="flex h-full min-h-0 flex-col"
	data-image-color-workspace
>
	<Tabs.List class="shrink-0 border-b px-3" aria-label={m.image_editor_color()}>
		{#each tools as tool (tool.id)}
			<Tabs.Trigger value={tool.id} class="whitespace-nowrap [@media(pointer:coarse)]:min-h-11">
				{tool.label}
			</Tabs.Trigger>
		{/each}
	</Tabs.List>
	<div
		class="image-editor-properties-scroll min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto p-3"
		bind:this={toolScroller}
	>
		<div class="space-y-1.5">
			<div
				class="segments grid grid-cols-2 rounded-md bg-muted p-0.5"
				{@attach segments}
				role="group"
				aria-label={m.image_editor_color()}
			>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class={[
						'h-7 text-xs [@media(pointer:coarse)]:h-11',
						scope === 'layer' ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
					]}
					aria-pressed={scope === 'layer'}
					onclick={() => setScope('layer')}
				>
					{m.image_editor_layers()}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					class={[
						'h-7 text-xs [@media(pointer:coarse)]:h-11',
						scope === 'page' ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
					]}
					aria-pressed={scope === 'page'}
					onclick={() => setScope('page')}
				>
					{m.image_editor_page()}
				</Button>
			</div>
			<p class="text-xs text-muted-foreground tabular-nums" aria-live="polite">
				{scope === 'page'
					? (activePage?.name ?? m.image_editor_page())
					: m.common_selected({ count: targetCount })}
			</p>
		</div>

		{#if targetCount === 0}
			<p class="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
				{m.image_editor_command_requires_selection()}
			</p>
		{:else}
			<Tabs.Content value="adjustments" class="space-y-4">
				{#if editor.colorWorkspaceTool === 'adjustments'}
					<section class="space-y-2">
						<h3 class="text-xs font-semibold text-foreground">{m.image_editor_quick_looks()}</h3>
						<div class="grid grid-cols-3 gap-1.5">
							{#each EDITOR_COLOR_GRADE_PRESETS as preset (preset.id)}
								<Button
									type="button"
									variant={activePresetID === preset.id ? 'secondary' : 'outline'}
									size="xs"
									disabled={!editor.canEdit}
									aria-pressed={activePresetID === preset.id}
									onclick={() => applyPreset(preset.adjustments)}
								>
									{editorColorGradePresetLabel(preset.id)}
								</Button>
							{/each}
						</div>
					</section>

					{#each visibleAdjustmentGroups as group (group.label)}
						<section class="space-y-2.5 border-t pt-3.5">
							<h3 class="text-xs font-semibold text-foreground">{group.label}</h3>
							{#each group.controls as [label, key, min, max] (key)}
								<SliderRow
									{label}
									value={adjustmentValue(key)}
									{min}
									{max}
									step={0.01}
									precision={0}
									displayScale={100}
									valueWidth="3rem"
									placeholder={m.common_mixed()}
									resetValue={0}
									resetLabel={m.common_reset()}
									disabled={!editor.canEdit}
									onbegin={() => {
										if (scope === 'page') {
											if (key !== 'blur' && activePage)
												editor.beginPageColorGradeGesture(activePage.id, key);
										} else editor.beginImageAdjustmentGesture(targetLayerIDs, key);
									}}
									onValueChange={(value) => previewAdjustment(key, value)}
									onValueCommit={(value) => commitAdjustment(key, value)}
									onValueCancel={() => {
										if (scope === 'page') editor.cancelPageColorGradeGesture();
										else editor.cancelImageAdjustmentGesture();
									}}
								/>
							{/each}
						</section>
					{/each}
				{/if}
			</Tabs.Content>
			<Tabs.Content value="curves">
				{#if editor.colorWorkspaceTool === 'curves'}
					<section class="video-editor-theme min-w-0">
						<fieldset disabled={!editor.canEdit}>
							<EditorColorCurves
								gpuEffect={curves}
								bind:activeChannel={editor.colorCurveChannel}
								ondraft={(params) => {
									if (params) previewTools('curves', params);
									else cancelTools();
								}}
								oncommit={(params) => {
									previewTools('curves', params);
									finishTools();
								}}
							/>
						</fieldset>
					</section>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="wheels">
				{#if editor.colorWorkspaceTool === 'wheels'}
					<section class="grid grid-cols-2 gap-x-4 gap-y-3">
						{#each EDITOR_COLOR_WHEELS as descriptor (descriptor.hue)}
							<div class="min-w-0 space-y-2">
								<div class="flex items-center justify-between text-xs">
									<Tip label={wheelTechnicalLabels[descriptor.level]}>
										{#snippet trigger(props)}
											<span {...props}>{wheelLabels[descriptor.level]}</span>
										{/snippet}
									</Tip>
									<Button
										size="xs"
										variant="ghost"
										disabled={!editor.canEdit}
										aria-label={`${m.common_reset()} ${wheelLabels[descriptor.level]}`}
										onclick={() => {
											const defaults = defaultEditorColorWheels();
											previewTools('wheels', {
												[descriptor.hue]: defaults[descriptor.hue],
												[descriptor.amount]: defaults[descriptor.amount],
												[descriptor.level]: defaults[descriptor.level]
											});
											finishTools();
										}}
									>
										{m.common_reset()}
									</Button>
								</div>
								<div class="relative mx-auto aspect-square w-full max-w-32">
									<EditorColorWheel
										label={wheelLabels[descriptor.level]}
										value={{ hue: wheels[descriptor.hue], amount: wheels[descriptor.amount] }}
										disabled={!editor.canEdit}
										mixed={wheelMixed(descriptor.hue, descriptor.amount)}
										onpreview={(value) =>
											previewTools('wheels', {
												[descriptor.hue]: value.hue,
												[descriptor.amount]: value.amount
											})}
										oncommit={(value) => {
											previewTools('wheels', {
												[descriptor.hue]: value.hue,
												[descriptor.amount]: value.amount
											});
											finishTools();
										}}
										oncancel={cancelTools}
									/>
								</div>
								<SliderRow
									showLabel={false}
									label={wheelLabels[descriptor.level]}
									value={wheelMixed(descriptor.level, descriptor.level)
										? null
										: wheels[descriptor.level]}
									min={descriptor.ring.min}
									max={descriptor.ring.max}
									step={0.01}
									precision={2}
									valueWidth="3rem"
									resetValue={defaultEditorColorWheels()[descriptor.level]}
									resetLabel={m.common_reset()}
									placeholder={m.common_mixed()}
									disabled={!editor.canEdit}
									onValueChange={(value) => previewTools('wheels', { [descriptor.level]: value })}
									onValueCommit={(value) => {
										previewTools('wheels', { [descriptor.level]: value });
										finishTools();
									}}
									onValueCancel={cancelTools}
								/>
							</div>
						{/each}
					</section>
				{/if}
			</Tabs.Content>
			<Tabs.Content value="scopes">
				{#if editor.colorWorkspaceTool === 'scopes'}
					<section
						class="video-editor-theme h-60 min-w-0 overflow-hidden rounded-md border"
						aria-label={m.video_editor_scopes()}
					>
						<EditorColorScopes
							itemId={activePage?.id ?? null}
							sample={editor.colorScopeSample}
							embedded
						/>
					</section>
				{/if}
			</Tabs.Content>
		{/if}
	</div>
	<div class="shrink-0 border-t bg-card px-3 py-2">
		<EditorColorComparison
			mode={editor.colorComparisonBefore ? 'before' : 'after'}
			disabled={!hasGrade}
			ariaLabel={m.video_editor_color_compare_mode()}
			afterLabel={m.video_editor_color_after()}
			beforeLabel={m.video_editor_color_before()}
			onmodechange={setComparison}
		/>
	</div>
</EditorTabs>
