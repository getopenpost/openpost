<script lang="ts">
	/**
	 * Color page viewer overlay: After, Before and Split with the split
	 * position, and the scopes column toggle, over the program viewer.
	 */
	import EditorColorComparison from '#lib/components/editor-color-comparison.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		colorPreviewStore,
		type ColorComparisonMode
	} from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { hasEnabledColorGrade } from '#lib/video-editor/effects/color-grade.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	let {
		itemIds,
		scopesVisible,
		ontogglescopes
	}: {
		/** Clips the comparison applies to. */
		itemIds: readonly string[];
		scopesVisible: boolean;
		ontogglescopes: () => void;
	} = $props();

	const hasGrade = $derived(
		itemIds.some((id) => hasEnabledColorGrade(timelineStore.itemById.get(id)?.effects))
	);
	// Without a grade there is nothing to compare, so the viewer shows the result.
	const mode = $derived<ColorComparisonMode>(hasGrade ? colorPreviewStore.comparisonMode : 'after');

	function setMode(next: ColorComparisonMode): void {
		if (next !== 'after' && !hasGrade) return;
		colorPreviewStore.setComparisonMode(next, itemIds);
	}
</script>

<div class="compare-overlay" data-color-compare-overlay>
	<EditorColorComparison
		compact
		{mode}
		disabled={!hasGrade}
		showSplit
		splitPosition={colorPreviewStore.splitPosition}
		ariaLabel={m.video_editor_color_compare_mode()}
		afterLabel={m.video_editor_color_after()}
		beforeLabel={m.video_editor_color_before()}
		splitLabel={m.video_editor_color_split()}
		splitPositionLabel={m.video_editor_color_split_position()}
		onmodechange={setMode}
		onsplitpositionchange={(value) => colorPreviewStore.setSplitPosition(value)}
	/>
	<button
		type="button"
		class="scopes-toggle"
		aria-pressed={scopesVisible}
		data-pressed={scopesVisible}
		onclick={ontogglescopes}
	>
		{m.video_editor_scopes()}
	</button>
</div>

<style>
	.compare-overlay {
		position: absolute;
		inset-inline-start: 0.75rem;
		bottom: 0.75rem;
		z-index: 20;
		display: flex;
		align-items: flex-start;
		gap: 0.375rem;
		border-radius: 0.5rem;
		border: 1px solid var(--video-editor-overlay-border);
		background: var(--video-editor-overlay);
		padding: 0.25rem;
		color: var(--video-editor-overlay-text);
		box-shadow: 0 4px 16px rgb(0 0 0 / 0.18);
	}
	.scopes-toggle {
		height: 1.75rem;
		border-radius: 0.25rem;
		border: 1px solid var(--video-editor-border);
		padding-inline: 0.625rem;
		font-size: 12px;
		color: var(--video-editor-muted);
	}
	.scopes-toggle:hover {
		color: var(--video-editor-text);
	}
	.scopes-toggle[data-pressed='true'] {
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.scopes-toggle:focus-visible {
		outline: 2px solid var(--video-editor-focus);
	}
</style>
