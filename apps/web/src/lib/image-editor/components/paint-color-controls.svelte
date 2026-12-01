<script lang="ts">
	import IconTooltip from './icon-tooltip.svelte';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import ColorPicker from '#lib/components/color-picker.svelte';
	import type { ImageEditorBrandColor } from '../types';

	let {
		primary,
		secondary = '',
		gradient = false,
		brandColors = [],
		recentColors = [],
		onPrimaryChange,
		onSecondaryChange = () => undefined,
		onCommit
	}: {
		primary: string;
		secondary?: string;
		gradient?: boolean;
		brandColors?: ImageEditorBrandColor[];
		recentColors?: string[];
		onPrimaryChange: (value: string) => void;
		onSecondaryChange?: (value: string) => void;
		onCommit: (value: string) => void;
	} = $props();
</script>

<div class="flex min-w-0 flex-wrap items-center gap-1" data-testid="image-editor-paint-colors">
	<div class="w-24 min-w-0 flex-1 sm:w-32 sm:flex-none">
		<ColorPicker
			label={gradient ? m.image_editor_gradient_start_color() : m.image_editor_foreground_color()}
			value={primary}
			{brandColors}
			{recentColors}
			onChange={onPrimaryChange}
			{onCommit}
		/>
	</div>
	{#if gradient}
		<IconTooltip label={m.image_editor_swap_gradient_colors()}>
			{#snippet trigger(props)}
				<Button
					{...props}
					variant="ghost"
					size="icon-xs"
					class="shrink-0 text-[var(--editor-text)] hover:text-[var(--editor-text)]"
					aria-label={m.image_editor_swap_gradient_colors()}
					onclick={() => {
						onPrimaryChange(secondary);
						onSecondaryChange(primary);
					}}
				>
					<ThemeIcon role="swap" />
				</Button>
			{/snippet}
		</IconTooltip>
		<div class="w-24 min-w-0 flex-1 sm:w-32 sm:flex-none">
			<ColorPicker
				label={m.image_editor_gradient_end_color()}
				value={secondary}
				{brandColors}
				{recentColors}
				onChange={onSecondaryChange}
				{onCommit}
			/>
		</div>
	{/if}
</div>
