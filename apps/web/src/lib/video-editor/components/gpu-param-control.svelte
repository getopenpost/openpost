<script lang="ts">
	/**
	 * One GPU effect parameter as an editor control row: numbers use
	 * NumberControl, booleans a SwitchRow, enums of up to four options a
	 * SegmentedRow and longer ones a SelectRow, colors a ColorRow. Numbers and
	 * colors preview through `ondraft` while dragging and commit once.
	 */
	import {
		ColorRow,
		ControlRow,
		NumberControl,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '$lib/components/editor-density';
	import { Input } from '$lib/components/ui/input';
	import type {
		GpuParamSchema,
		GpuParamValue,
		GpuParamValues
	} from '$lib/video-editor/effects/gpu/types';
	import { gpuOptionLabel, gpuParamLabel } from '$lib/video-editor/effects/gpu/i18n';
	import { m } from '$lib/paraglide/messages';
	import { ProtectedIcon } from '$lib/themes/icons';

	let {
		param,
		value,
		effectLabel,
		descriptionId,
		oncommit,
		ondraft,
		keyframe
	}: {
		param: GpuParamSchema;
		value: GpuParamValue | undefined;
		effectLabel: string;
		descriptionId?: string;
		oncommit: (value: GpuParamValue) => void;
		/** Live preview of this parameter while dragging; null clears it. */
		ondraft?: (params: GpuParamValues | null) => void;
		keyframe?: {
			autoEnabled: boolean;
			hasTrack: boolean;
			atCurrentFrame: boolean;
			canKeyframe: boolean;
			onToggleAuto: () => void;
			onToggleKeyframe: () => void;
		};
	} = $props();

	let draftText = $state<string | null>(null);

	const numericValue = $derived(
		Number.isFinite(Number(value ?? param.default))
			? Number(value ?? param.default)
			: Number(param.default)
	);
	const stringValue = $derived(String(value ?? param.default));
	const booleanValue = $derived((value ?? param.default) === true);
	const localizedParamLabel = $derived(gpuParamLabel(param));
	const localizedOptions = $derived(
		param.type === 'select'
			? param.options.map((option) => ({ value: option.value, label: gpuOptionLabel(option) }))
			: []
	);
	const keyframeLabel = $derived(`${effectLabel}: ${localizedParamLabel}`);
	const colorAlpha = $derived(stringValue.length === 9 ? stringValue.slice(7) : '');

	function preview(next: GpuParamValue): void {
		ondraft?.({ [param.name]: next });
	}

	function commit(next: GpuParamValue): void {
		ondraft?.(null);
		oncommit(next);
	}

	function commitText(): void {
		if (draftText === null) return;
		const next = draftText;
		draftText = null;
		if (next !== stringValue) oncommit(next);
	}
</script>

{#snippet keyframeControls()}
	{#if keyframe}
		<span class="flex items-center">
			<button
				type="button"
				class={`grid size-[22px] shrink-0 place-items-center rounded text-[10px] font-semibold hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] ${keyframe.autoEnabled ? 'bg-[var(--video-editor-selection)] text-[var(--video-editor-selection-text)]' : 'text-[var(--video-editor-muted)]'}`}
				aria-pressed={keyframe.autoEnabled}
				aria-label={keyframe.autoEnabled
					? m.video_editor_effects_auto_key_disable({ parameter: keyframeLabel })
					: m.video_editor_effects_auto_key_enable({ parameter: keyframeLabel })}
				title={keyframe.autoEnabled
					? m.video_editor_effects_auto_key_disable({ parameter: keyframeLabel })
					: m.video_editor_effects_auto_key_enable({ parameter: keyframeLabel })}
				onclick={keyframe.onToggleAuto}>A</button
			>
			<button
				type="button"
				class={`grid size-[22px] shrink-0 place-items-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-35 ${keyframe.hasTrack ? 'text-[var(--video-editor-primary)]' : 'text-[var(--video-editor-muted)]'}`}
				disabled={!keyframe.canKeyframe}
				aria-label={keyframe.atCurrentFrame
					? m.video_editor_effects_keyframe_remove({ parameter: keyframeLabel })
					: m.video_editor_effects_keyframe_add({ parameter: keyframeLabel })}
				title={keyframe.atCurrentFrame
					? m.video_editor_effects_keyframe_remove({ parameter: keyframeLabel })
					: m.video_editor_effects_keyframe_add({ parameter: keyframeLabel })}
				onclick={keyframe.onToggleKeyframe}
			>
				<ProtectedIcon
					icon="editor-keyframe"
					class={`size-2.5 ${keyframe.atCurrentFrame ? 'fill-current' : ''}`}
				/>
			</button>
		</span>
	{/if}
{/snippet}

{#if !param.type || param.type === 'number'}
	<NumberControl
		label={localizedParamLabel}
		value={numericValue}
		defaultValue={param.default}
		min={param.min}
		max={param.max}
		step={param.step}
		describedBy={descriptionId}
		resetLabel={m.editor_control_reset({ name: keyframeLabel })}
		oninput={preview}
		oncommit={commit}
		oncancel={() => ondraft?.(null)}
		keyframe={keyframe ? keyframeControls : undefined}
	/>
{:else if param.type === 'boolean'}
	<SwitchRow label={localizedParamLabel} checked={booleanValue} onchange={oncommit} />
{:else if param.type === 'select' && localizedOptions.length <= 4}
	<SegmentedRow
		label={localizedParamLabel}
		value={stringValue}
		options={localizedOptions}
		defaultValue={param.default}
		onchange={oncommit}
	/>
{:else if param.type === 'select'}
	<SelectRow
		label={localizedParamLabel}
		value={stringValue}
		options={localizedOptions}
		defaultValue={param.default}
		onchange={oncommit}
	/>
{:else if param.type === 'color'}
	<ColorRow
		label={localizedParamLabel}
		value={stringValue.slice(0, 7)}
		defaultValue={param.default.slice(0, 7)}
		oninput={(next) => preview(`${next}${colorAlpha}`)}
		oncommit={(next) => commit(`${next}${colorAlpha}`)}
		keyframe={keyframe ? keyframeControls : undefined}
	/>
{:else if param.type === 'text'}
	<ControlRow label={localizedParamLabel} affordances={false}>
		<Input
			class="h-[var(--editor-22,22px)] min-w-0 flex-1 text-xs [@media(pointer:coarse)]:h-11"
			value={draftText ?? stringValue}
			maxlength={param.maxLength}
			aria-label={keyframeLabel}
			aria-describedby={descriptionId}
			oninput={(event) => (draftText = event.currentTarget.value)}
			onblur={commitText}
			onkeydown={(event) => {
				event.stopPropagation();
				if (event.key === 'Enter') event.currentTarget.blur();
				if (event.key === 'Escape') {
					draftText = null;
					event.currentTarget.blur();
				}
			}}
		/>
	</ControlRow>
{/if}
