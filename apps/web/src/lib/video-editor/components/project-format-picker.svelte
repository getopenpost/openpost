<script lang="ts">
	/**
	 * The one canvas format picker: four preset cards plus Custom (width,
	 * height and optionally frame rate), and Swap orientation. Used by the New
	 * video dialog, Project settings and the inspector's canvas panel.
	 *
	 * `value` is bindable. `onchange` fires after every committed change, so
	 * live surfaces (the inspector) can apply it immediately.
	 */
	import AppSelect from '#lib/components/app-select.svelte';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { untrack } from 'svelte';
	import { projectPresetName } from '#lib/video-editor/project/preset-label.ts';
	import {
		formatProjectAspectRatio,
		matchProjectPreset,
		MAX_PROJECT_HEIGHT,
		MAX_PROJECT_WIDTH,
		MIN_PROJECT_HEIGHT,
		MIN_PROJECT_WIDTH,
		PROJECT_FPS_OPTIONS,
		PROJECT_PRESETS,
		type ProjectCreationSettings
	} from '#lib/video-editor/project/project-presets.ts';

	let {
		value = $bindable(),
		showFps = true,
		minimumWidth = MIN_PROJECT_WIDTH,
		minimumHeight = MIN_PROJECT_HEIGHT,
		compact = false,
		initialCustom = false,
		disabled = false,
		onchange
	}: {
		value: ProjectCreationSettings;
		/** Offer the frame rate under Custom. The open editor keeps its frame rate. */
		showFps?: boolean;
		minimumWidth?: number;
		minimumHeight?: number;
		/** Narrow layout for the inspector. */
		compact?: boolean;
		/** Start with the custom size fields open. */
		initialCustom?: boolean;
		disabled?: boolean;
		onchange?: (value: ProjectCreationSettings) => void;
	} = $props();

	const id = $props.id();
	let customChosen = $state(untrack(() => initialCustom));
	const matched = $derived(matchProjectPreset(value.width, value.height));
	const custom = $derived(customChosen || !matched);
	const fpsOptions = $derived(
		[...new Set([...PROJECT_FPS_OPTIONS, value.fps])]
			.sort((left, right) => left - right)
			.map((fps) => ({ value: String(fps), label: `${fps} fps` }))
	);

	function commit(next: ProjectCreationSettings): void {
		value = next;
		onchange?.(next);
	}

	function choosePreset(width: number, height: number): void {
		customChosen = false;
		if (width === value.width && height === value.height) return;
		commit({ ...value, width, height });
	}

	function commitDimension(dimension: 'width' | 'height', input: HTMLInputElement): void {
		const number = Number(input.value);
		const minimum = dimension === 'width' ? minimumWidth : minimumHeight;
		const maximum = dimension === 'width' ? MAX_PROJECT_WIDTH : MAX_PROJECT_HEIGHT;
		if (!Number.isInteger(number) || number < minimum || number > maximum) {
			input.value = String(value[dimension]);
			return;
		}
		if (number !== value[dimension]) commit({ ...value, [dimension]: number });
	}

	/** A frame whose longer side is 2.5rem, so every card shows its true shape. */
	function frameStyle(width: number, height: number): string {
		const longest = Math.max(width, height);
		return `width: ${(2.5 * width) / longest}rem; height: ${(2.5 * height) / longest}rem;`;
	}

	function swap(): void {
		if (value.width === value.height) return;
		commit({ ...value, width: value.height, height: value.width });
	}
</script>

<div class="grid gap-3">
	<div
		class={compact
			? 'grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-1.5'
			: 'grid grid-cols-[repeat(auto-fill,minmax(5.75rem,1fr))] gap-2'}
		role="group"
		aria-label={m.video_editor_format()}
	>
		{#each PROJECT_PRESETS as preset (preset.id)}
			{@const selected = !custom && matched?.id === preset.id}
			{@const ratio = formatProjectAspectRatio(preset.width, preset.height)}
			<Tip label={`${preset.width} × ${preset.height}`}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						aria-pressed={selected}
						aria-label={`${projectPresetName(preset.id)} ${ratio}`}
						{disabled}
						class="format-card"
						data-selected={selected}
						onclick={() => choosePreset(preset.width, preset.height)}
					>
						<span class="format-frame" aria-hidden="true">
							<span style={frameStyle(preset.width, preset.height)}></span>
						</span>
						<span class="block truncate font-medium">{projectPresetName(preset.id)}</span>
						<span class="block text-[var(--video-editor-muted)] tabular-nums">{ratio}</span>
					</button>
				{/snippet}
			</Tip>
		{/each}
		<button
			type="button"
			aria-pressed={custom}
			aria-label={m.video_editor_project_preset_custom()}
			{disabled}
			class="format-card"
			data-selected={custom}
			onclick={() => (customChosen = true)}
		>
			<span class="format-frame" aria-hidden="true">
				<span class="grid place-items-center" style={frameStyle(4, 3)}>
					<ThemeIcon role="add" class="size-4 opacity-70" />
				</span>
			</span>
			<span class="block truncate font-medium">{m.video_editor_project_preset_custom()}</span>
			<span class="block text-[var(--video-editor-muted)] tabular-nums">
				{custom ? formatProjectAspectRatio(value.width, value.height) : '-'}
			</span>
		</button>
	</div>

	{#if custom}
		<div class={showFps && !compact ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-2 gap-2'}>
			<div class="grid gap-1">
				<label for={`${id}-width`} class="text-xs font-medium"
					>{m.video_editor_project_width()}</label
				>
				<Input
					id={`${id}-width`}
					type="number"
					value={value.width}
					min={minimumWidth}
					max={MAX_PROJECT_WIDTH}
					step="1"
					{disabled}
					onchange={(event) => commitDimension('width', event.currentTarget)}
				/>
			</div>
			<div class="grid gap-1">
				<label for={`${id}-height`} class="text-xs font-medium"
					>{m.video_editor_project_height()}</label
				>
				<Input
					id={`${id}-height`}
					type="number"
					value={value.height}
					min={minimumHeight}
					max={MAX_PROJECT_HEIGHT}
					step="1"
					{disabled}
					onchange={(event) => commitDimension('height', event.currentTarget)}
				/>
			</div>
			{#if showFps}
				<div class={compact ? 'col-span-2 grid gap-1' : 'grid gap-1'}>
					<label for={`${id}-fps`} class="text-xs font-medium"
						>{m.video_editor_project_frame_rate()}</label
					>
					<AppSelect
						id={`${id}-fps`}
						value={String(value.fps)}
						options={fpsOptions}
						{disabled}
						onValueChange={(next) => commit({ ...value, fps: Number(next) })}
					/>
				</div>
			{/if}
		</div>
	{/if}

	<div class="flex flex-wrap items-center justify-between gap-2">
		<span class="text-xs text-[var(--video-editor-muted)] tabular-nums">
			{#if !custom}<bdi dir="ltr">{value.width} × {value.height}</bdi>{showFps
					? ` · ${value.fps} fps`
					: ''}{/if}
		</span>
		<Button
			type="button"
			variant="ghost"
			size="sm"
			disabled={disabled || value.width === value.height}
			onclick={swap}
		>
			<ThemeIcon role="swap" class="size-4" />
			{m.video_editor_format_swap()}
		</Button>
	</div>
</div>

<style>
	.format-card {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.125rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 0.5rem;
		background: transparent;
		padding: 0.5rem;
		text-align: start;
		font-size: 0.8125rem;
		line-height: 1.25rem;
		transition: border-color 160ms ease-out;
	}
	.format-card:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
	}
	.format-card[data-selected='true'] {
		border-color: var(--video-editor-focus);
		background: var(--video-editor-control-hover);
	}
	.format-card:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 2px;
	}
	.format-card:disabled {
		opacity: 0.6;
	}
	.format-frame {
		display: flex;
		height: 2.75rem;
		align-items: center;
		justify-content: center;
		margin-block-end: 0.25rem;
	}
	.format-frame > span {
		border: 1.5px solid currentColor;
		border-radius: 3px;
		opacity: 0.55;
	}
	.format-card[data-selected='true'] .format-frame > span {
		border-color: var(--video-editor-focus);
		opacity: 1;
	}
	@media (prefers-reduced-motion: reduce) {
		.format-card {
			transition: none;
		}
	}
</style>
