<script lang="ts">
	/** One property in the keyframe editor's property column: lock, label, value, `‹ ◆ ›`. */
	import { ScrubField } from '#lib/components/editor-density/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { createPropertyGesture } from '#lib/video-editor/timeline/actions/property-gesture.ts';
	import { updateAnimatedPropertiesLive } from '#lib/video-editor/timeline/actions/keyframes.ts';
	import { autoKeyframeStore } from '#lib/video-editor/timeline/stores/auto-keyframe-store.svelte.ts';
	import { keyframeValueToHexColor } from '#lib/video-editor/timeline/color-keyframes.ts';
	import PropertyKeyControl from './property-key-control.svelte';
	import type { KeyframeRow } from './keyframe-rows';

	let {
		item,
		row,
		value,
		frames,
		relativeFrame,
		active,
		locked,
		editable,
		compact = false,
		onactivate,
		ontogglelock,
		ontogglekey,
		onseek,
		onedit
	}: {
		item: TimelineItem;
		row: KeyframeRow;
		/** Value at the parked playhead, in the lane's units. */
		value: number;
		/** Item-relative key frames, ascending. */
		frames: readonly number[];
		/** Item-relative parked playhead. */
		relativeFrame: number;
		active: boolean;
		locked: boolean;
		/** False when the playhead is outside the clip or on a transition. */
		editable: boolean;
		/** Narrow column (Edit timeline): no lock and a shorter value field without units. */
		compact?: boolean;
		onactivate: () => void;
		ontogglelock: () => void;
		ontogglekey: () => void;
		onseek: (frame: number) => void;
		onedit: () => void;
	} = $props();

	const gesture = createPropertyGesture({
		command: () => ({
			type: 'SET_ANIMATED_PROPERTIES',
			payload: { ids: [item.id], properties: [row.property] }
		}),
		write: (next) => {
			updateAnimatedPropertiesLive(
				item.id,
				item.from + relativeFrame,
				{ [row.property]: next },
				() => autoKeyframeStore.recording
			);
		},
		enabled: () => editable && !locked,
		onedit: () => onedit()
	});
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="property-row"
	data-active={active}
	data-locked={locked}
	data-compact={compact}
	data-keyframe-row={row.property}
	onclick={onactivate}
>
	{#if !compact}
		<Tip
			label={locked
				? m.video_editor_keyframe_sheet_unlock({ property: row.label })
				: m.video_editor_keyframe_sheet_lock({ property: row.label })}
		>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="lock"
					aria-pressed={locked}
					aria-label={locked
						? m.video_editor_keyframe_sheet_unlock({ property: row.label })
						: m.video_editor_keyframe_sheet_lock({ property: row.label })}
					onclick={(event) => {
						event.stopPropagation();
						ontogglelock();
					}}
				>
					<ThemeIcon role="lock" class="size-3" />
				</button>
			{/snippet}
		</Tip>
	{/if}
	<Tip label={row.label}>
		{#snippet trigger(props)}
			<span {...props} class="label">{row.label}</span>
		{/snippet}
	</Tip>
	<div class="value">
		{#if row.color}
			<Tip label={keyframeValueToHexColor(value)}>
				{#snippet trigger(props)}
					<span {...props} class="swatch" style:background={keyframeValueToHexColor(value)}></span>
				{/snippet}
			</Tip>
		{:else}
			<ScrubField
				boxed
				ariaLabel={row.label}
				{value}
				min={row.min}
				max={row.max}
				step={row.decimals === 0 ? 1 : 10 ** -row.decimals}
				precision={row.decimals}
				suffix={compact ? '' : row.unit}
				disabled={!editable || locked}
				onbegin={gesture.onbegin}
				onValueChange={gesture.oninput}
				onValueCommit={gesture.oncommit}
				onValueCancel={gesture.oncancel}
			/>
		{/if}
	</div>
	<PropertyKeyControl
		label={row.label}
		{frames}
		currentFrame={relativeFrame}
		disabled={!editable || locked}
		ontoggle={ontogglekey}
		{onseek}
	/>
</div>

<style>
	.property-row {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		height: 100%;
		padding-inline: 0.25rem 0.375rem;
		border-bottom: 1px solid var(--video-editor-grid);
		cursor: default;
	}
	.property-row[data-active='true'] {
		background: var(--video-editor-accent-faint);
		box-shadow: inset 2px 0 0 var(--video-editor-accent);
	}
	:global([dir='rtl']) .property-row[data-active='true'] {
		box-shadow: inset -2px 0 0 var(--video-editor-accent);
	}
	.lock {
		display: grid;
		place-items: center;
		width: 1.125rem;
		height: 1.125rem;
		flex-shrink: 0;
		border-radius: 0.25rem;
		color: var(--video-editor-muted);
		opacity: 0;
	}
	.property-row:hover .lock,
	.lock:focus-visible,
	.property-row[data-locked='true'] .lock {
		opacity: 1;
	}
	.property-row[data-locked='true'] .lock {
		color: var(--video-editor-accent-strong);
	}
	.lock:focus-visible {
		outline: 2px solid var(--video-editor-focus);
	}
	.label {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		color: var(--video-editor-text);
	}
	.property-row[data-locked='true'] .label {
		color: var(--video-editor-muted);
	}
	.value {
		width: 4.25rem;
		flex-shrink: 0;
	}
	[data-compact='true'] .value {
		display: none;
		width: 3.25rem;
	}
	/* The narrow Edit column shows a value only on the row being worked on. */
	[data-compact='true']:hover .value,
	[data-compact='true']:focus-within .value,
	[data-compact='true'][data-active='true'] .value {
		display: block;
	}
	[data-compact='true'] {
		gap: 0.125rem;
		padding-inline-start: 0.5rem;
	}
	.swatch {
		display: block;
		width: 100%;
		height: 1.125rem;
		border-radius: 0.25rem;
		border: 1px solid var(--video-editor-border);
	}
	@media (pointer: coarse) {
		.lock {
			opacity: 1;
		}
	}
</style>
