<script lang="ts">
	import { sequenceStore } from '../sequences/sequence-store.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { formatShortcutBinding } from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '../settings/keyboard-shortcuts.svelte';
	import type { KeyframeProperty, TimelineItem } from '../project/types';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { editorKeyframes } from '../timeline/keyframe-editor';
	import { keyframeValueAt } from '../timeline/keyframe-value';
	import { canSetKeyframeAt, setKeyframe, removeKeyframe } from '../timeline/actions/keyframes';
	import { execute } from '../timeline/commands/command-store.svelte';

	let {
		items,
		property,
		label,
		onedit
	}: {
		items: TimelineItem[];
		/** One property, or several keyed together as one value (Position X and Y). */
		property: KeyframeProperty | KeyframeProperty[];
		label: string;
		onedit: () => void;
	} = $props();
	const properties = $derived(Array.isArray(property) ? property : [property]);
	const keys = $derived(items.map((item) => properties.map((name) => editorKeyframes(item, name))));
	const atPlayhead = $derived(
		items.length > 0 &&
			items.every((item, index) =>
				keys[index].every((track) =>
					track.some((key) => key.frame === timelineStore.currentFrame - item.from)
				)
			)
	);
	const animated = $derived(keys.some((tracks) => tracks.some((track) => track.length > 0)));
	const editable = $derived(
		items.length > 0 && items.every((item) => canSetKeyframeAt(item.id, timelineStore.currentFrame))
	);
	const tipLabel = $derived(
		atPlayhead
			? m.video_editor_effects_keyframe_remove({ parameter: label })
			: m.video_editor_effects_keyframe_add({ parameter: label })
	);
	const keyframeShortcut = $derived.by(() => {
		const binding = keyboardShortcuts.bindings.EDIT_KEYFRAME_ADD;
		return binding ? formatShortcutBinding(binding) : '';
	});

	function toggle(): void {
		if (!editable) return;
		const remove = atPlayhead;
		let changed = false;
		execute('TOGGLE_PROPERTY_KEYFRAME', () => {
			for (const item of items) {
				const frame = timelineStore.currentFrame - item.from;
				for (const name of properties) {
					changed =
						(remove
							? removeKeyframe(item.id, name, frame)
							: setKeyframe(
									item.id,
									name,
									frame,
									keyframeValueAt(item, name, timelineStore.currentFrame, {
										width: sequenceStore.activeWidth,
										height: sequenceStore.activeHeight
									})
								)) || changed;
				}
			}
		});
		if (changed) onedit();
	}
</script>

<Tip label={tipLabel} shortcut={keyframeShortcut}>
	{#snippet trigger(props)}
		{#if !editable}
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<span {...props} class="inline-flex" tabindex="0">
				<button
					type="button"
					data-property-affordance
					data-keyed={animated || undefined}
					class:active={animated}
					class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] transition-colors hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-35 motion-reduce:transition-none [&.active]:text-[var(--video-editor-primary)] [@media(pointer:coarse)]:size-11"
					aria-label={tipLabel}
					aria-pressed={atPlayhead}
					disabled
				>
					<ProtectedIcon
						icon="editor-keyframe"
						class={`size-2.5 ${atPlayhead ? 'fill-current' : ''}`}
					/>
				</button>
			</span>
		{:else}
			<button
				{...props}
				type="button"
				data-property-affordance
				data-keyed={animated || undefined}
				class:active={animated}
				class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] transition-colors hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-35 motion-reduce:transition-none [&.active]:text-[var(--video-editor-primary)] [@media(pointer:coarse)]:size-11"
				aria-label={tipLabel}
				aria-pressed={atPlayhead}
				onclick={toggle}
			>
				<ProtectedIcon
					icon="editor-keyframe"
					class={`size-2.5 ${atPlayhead ? 'fill-current' : ''}`}
				/>
			</button>
		{/if}
	{/snippet}
</Tip>
