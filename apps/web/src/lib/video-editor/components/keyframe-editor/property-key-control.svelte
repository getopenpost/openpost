<script lang="ts">
	/**
	 * `‹ ◆ ›` for one animatable value: jump to the previous key, add or remove
	 * the key at the playhead, jump to the next key. The diamond is filled on a
	 * key, outlined in the accent when the value is animated but has no key at
	 * the playhead, and hollow otherwise.
	 */
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';

	let {
		label,
		frames,
		currentFrame,
		disabled = false,
		collapseNav = false,
		ontoggle,
		onseek
	}: {
		/** Property label for the accessible names. */
		label: string;
		/** Item-relative key frames, ascending. */
		frames: readonly number[];
		/** Item-relative playhead frame. */
		currentFrame: number;
		disabled?: boolean;
		/** Drop the arrows entirely (instead of hiding them in place) while there are no keys. */
		collapseNav?: boolean;
		ontoggle: () => void;
		onseek: (frame: number) => void;
	} = $props();

	const onKey = $derived(frames.includes(currentFrame));
	const previous = $derived(frames.findLast((frame) => frame < currentFrame));
	const next = $derived(frames.find((frame) => frame > currentFrame));
	function shortcut(id: EditorShortcutId): string {
		const binding = keyboardShortcuts.bindings[id];
		return binding ? formatShortcutBinding(binding) : '';
	}
	const keyState = $derived(onKey ? 'on' : frames.length > 0 ? 'animated' : 'off');
</script>

<div class="key-control" data-key-state={keyState} data-collapse-nav={collapseNav}>
	<Tip
		label={frames.length === 0
			? ''
			: previous === undefined
				? m.video_editor_keyframe_no_previous()
				: m.video_editor_keyframe_previous_for({ property: label })}
		shortcut={previous === undefined ? '' : shortcut('KEYFRAME_PREVIOUS')}
	>
		{#snippet trigger(props)}
			{#if previous === undefined}
				<!-- A disabled button gets no pointer events, so the wrapper opens the tooltip. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span {...props} class="inline-flex" tabindex={frames.length > 0 ? 0 : undefined}>
					<button
						type="button"
						class="key-nav"
						aria-label={m.video_editor_keyframe_previous_for({ property: label })}
						disabled
					>
						<ThemeIcon role="chevron-left" class="size-3" />
					</button>
				</span>
			{:else}
				<button
					{...props}
					type="button"
					class="key-nav"
					aria-label={m.video_editor_keyframe_previous_for({ property: label })}
					onclick={() => previous !== undefined && onseek(previous)}
				>
					<ThemeIcon role="chevron-left" class="size-3" />
				</button>
			{/if}
		{/snippet}
	</Tip>
	<Tip
		label={onKey
			? m.video_editor_keyframe_remove_for({ property: label })
			: m.video_editor_keyframe_add_for({ property: label })}
		shortcut={shortcut('EDIT_KEYFRAME_ADD')}
	>
		{#snippet trigger(props)}
			<button
				{...props}
				type="button"
				class="key-toggle"
				aria-pressed={onKey}
				aria-label={onKey
					? m.video_editor_keyframe_remove_for({ property: label })
					: m.video_editor_keyframe_add_for({ property: label })}
				{disabled}
				onclick={ontoggle}
			>
				<ProtectedIcon icon="editor-keyframe" class="size-3" />
			</button>
		{/snippet}
	</Tip>
	<Tip
		label={frames.length === 0
			? ''
			: next === undefined
				? m.video_editor_keyframe_no_next()
				: m.video_editor_keyframe_next_for({ property: label })}
		shortcut={next === undefined ? '' : shortcut('KEYFRAME_NEXT')}
	>
		{#snippet trigger(props)}
			{#if next === undefined}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span {...props} class="inline-flex" tabindex={frames.length > 0 ? 0 : undefined}>
					<button
						type="button"
						class="key-nav"
						aria-label={m.video_editor_keyframe_next_for({ property: label })}
						disabled
					>
						<ThemeIcon role="chevron-right" class="size-3" />
					</button>
				</span>
			{:else}
				<button
					{...props}
					type="button"
					class="key-nav"
					aria-label={m.video_editor_keyframe_next_for({ property: label })}
					onclick={() => next !== undefined && onseek(next)}
				>
					<ThemeIcon role="chevron-right" class="size-3" />
				</button>
			{/if}
		{/snippet}
	</Tip>
</div>

<style>
	.key-control {
		display: inline-flex;
		align-items: center;
		flex-shrink: 0;
	}
	.key-nav,
	.key-toggle {
		display: grid;
		place-items: center;
		height: 1.25rem;
		border-radius: 0.25rem;
		color: var(--video-editor-muted);
	}
	.key-nav {
		width: 1rem;
	}
	.key-toggle {
		width: 1.25rem;
	}
	.key-nav:hover:not(:disabled),
	.key-toggle:hover:not(:disabled) {
		background: var(--video-editor-control-hover);
		color: var(--video-editor-text);
	}
	.key-nav:disabled {
		opacity: 0.3;
	}
	/* Arrows only mean something once the value is animated. */
	[data-key-state='off'] .key-nav {
		visibility: hidden;
	}
	[data-key-state='off'][data-collapse-nav='true'] .key-nav {
		display: none;
	}
	.key-toggle:disabled {
		opacity: 0.4;
	}
	.key-nav:focus-visible,
	.key-toggle:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -1px;
	}
	.key-toggle :global(svg) {
		fill: transparent;
	}
	[data-key-state='animated'] .key-toggle {
		color: var(--video-editor-keyframe);
	}
	[data-key-state='on'] .key-toggle {
		color: var(--video-editor-keyframe);
	}
	[data-key-state='on'] .key-toggle :global(svg) {
		fill: currentColor;
	}
	@media (pointer: coarse) {
		.key-nav,
		.key-toggle {
			min-width: 2.75rem;
			min-height: 2.75rem;
		}
	}
</style>
