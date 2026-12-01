<script lang="ts">
	/*
	 * Drawn keyboard for the keyboard shortcuts dialog. Adapted from FreeCut (MIT),
	 * src/features/settings/components/hotkey-editor.tsx (KeyboardPreview/KeyCap).
	 * Keys scale with the container width (container query units), so the
	 * keyboard never clips; modifier keys toggle the shown layer.
	 */
	import type { EditorShortcutId } from '@openpost/editor-shared/settings';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		isModifierToken,
		type KeyboardKey,
		type KeyboardRow,
		type ShortcutModifier
	} from './keyboard-shortcuts-model';

	let {
		rows,
		layer,
		commands,
		lit,
		filteredToken,
		keyLabel,
		commandLabel,
		commandColor,
		onToggleModifier,
		onKey
	}: {
		rows: readonly KeyboardRow[];
		layer: readonly ShortcutModifier[];
		/** Commands bound on the active layer, by primary key. */
		commands: ReadonlyMap<string, EditorShortcutId[]>;
		/** Tokens of the selected or recording binding. */
		lit: ReadonlySet<string>;
		filteredToken: string | null;
		keyLabel: (token: string) => string;
		commandLabel: (id: EditorShortcutId) => string;
		commandColor: (id: EditorShortcutId) => string;
		onToggleModifier: (modifier: ShortcutModifier) => void;
		onKey: (token: string) => void;
	} = $props();

	function title(key: KeyboardKey): string | undefined {
		if (!key.token || isModifierToken(key.token)) return undefined;
		const ids = commands.get(key.token);
		const label = keyLabel(key.token);
		return ids?.length
			? `${label}: ${ids.map(commandLabel).join(', ')}`
			: m.video_editor_shortcuts_key_free({ key: label });
	}
</script>

{#snippet cap(key: KeyboardKey)}
	{#if key.gap}
		<span class="shortcut-key-gap" style:flex-grow={key.width ?? 1} aria-hidden="true"></span>
	{:else if !key.token}
		<span class="shortcut-key" data-inert style:flex-grow={key.width ?? 1} aria-hidden="true"
			>{key.label}</span
		>
	{:else if isModifierToken(key.token)}
		{@const modifier = key.token}
		<button
			type="button"
			class="shortcut-key"
			data-modifier
			data-lit={lit.has(modifier) || undefined}
			style:flex-grow={key.width ?? 1}
			aria-pressed={layer.includes(modifier)}
			onclick={() => onToggleModifier(modifier)}>{keyLabel(modifier)}</button
		>
	{:else}
		{@const token = key.token}
		{@const ids = commands.get(token)}
		{@const keyTitle = title(key)}
		<Tip label={keyTitle ?? ''} side="top">
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="shortcut-key"
					data-bound={ids ? '' : undefined}
					data-lit={lit.has(token) || undefined}
					data-filtered={filteredToken === token || undefined}
					style:flex-grow={key.width ?? 1}
					style:--shortcut-group={ids?.[0] ? commandColor(ids[0]) : undefined}
					aria-label={keyTitle}
					onclick={() => onKey(token)}>{keyLabel(token)}</button
				>
			{/snippet}
		</Tip>
	{/if}
{/snippet}

<div
	class="shortcut-keyboard"
	dir="ltr"
	role="group"
	aria-label={m.video_editor_shortcuts_keyboard()}
>
	{#each rows as row, index (index)}
		<div class="shortcut-row" data-function-row={index === 0 || undefined}>
			<div class="shortcut-block" style:flex-grow={15}>
				{#each row.main as key (key.id)}{@render cap(key)}{/each}
			</div>
			<div class="shortcut-block" style:flex-grow={3}>
				{#each row.nav as key (key.id)}{@render cap(key)}{/each}
			</div>
		</div>
	{/each}
</div>

<style>
	.shortcut-keyboard {
		container-type: inline-size;
		display: flex;
		flex-direction: column;
		gap: 4px;
		/* 18 key units plus the gap between the main block and the nav cluster. */
		--shortcut-unit: calc((100cqi - 12px) / 18.4);
	}
	.shortcut-row {
		display: flex;
		gap: 12px;
		height: calc(var(--shortcut-unit) * 0.78);
	}
	.shortcut-row[data-function-row] {
		height: calc(var(--shortcut-unit) * 0.6);
		margin-block-end: 4px;
	}
	.shortcut-block {
		display: flex;
		flex-basis: 0;
		gap: 4px;
		min-width: 0;
	}
	.shortcut-key,
	.shortcut-key-gap {
		flex-basis: 0;
		min-width: 0;
	}
	.shortcut-key {
		display: flex;
		align-items: center;
		justify-content: center;
		overflow: hidden;
		border: 1px solid var(--video-editor-border);
		border-radius: 5px;
		background: var(--video-editor-control);
		color: var(--video-editor-muted);
		font-size: clamp(9px, calc(var(--shortcut-unit) * 0.26), 12px);
		font-weight: 500;
		line-height: 1;
		white-space: nowrap;
		text-overflow: clip;
		transition:
			background-color 160ms ease-out,
			border-color 160ms ease-out,
			color 160ms ease-out;
	}
	.shortcut-key[data-inert] {
		opacity: 0.55;
	}
	button.shortcut-key {
		cursor: pointer;
	}
	button.shortcut-key:hover {
		border-color: var(--video-editor-focus-border, var(--video-editor-focus));
		color: var(--video-editor-text);
	}
	button.shortcut-key:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.shortcut-key[data-modifier] {
		color: var(--video-editor-text);
	}
	.shortcut-key[data-modifier][aria-pressed='true'] {
		border-color: var(--video-editor-focus);
		background: color-mix(in oklab, var(--video-editor-focus) 18%, var(--video-editor-control));
	}
	.shortcut-key[data-bound] {
		border-color: color-mix(in oklab, var(--shortcut-group) 55%, var(--video-editor-border));
		background: color-mix(in oklab, var(--shortcut-group) 22%, var(--video-editor-control));
		color: var(--video-editor-text);
	}
	.shortcut-key[data-lit] {
		border-color: var(--video-editor-focus);
		box-shadow: inset 0 0 0 1px var(--video-editor-focus);
		background: color-mix(in oklab, var(--video-editor-focus) 30%, var(--video-editor-control));
		color: var(--video-editor-text);
	}
	.shortcut-key[data-filtered] {
		outline: 2px dashed var(--video-editor-focus);
		outline-offset: 1px;
	}
	@media (pointer: coarse) {
		.shortcut-row {
			min-height: 2.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.shortcut-key {
			transition: none;
		}
	}
</style>
