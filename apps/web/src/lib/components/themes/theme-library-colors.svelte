<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import type { BuiltInColor, ThemeColorId, ThemeScheme } from '#lib/themes/index.ts';
	import type { ThemeReference } from './theme-library-model';

	/**
	 * The accent colour for the selected built-in style. Custom themes carry
	 * their own colours, so the row is disabled while one is selected.
	 */
	interface Props {
		options: { color: BuiltInColor; reference: ThemeReference }[];
		selected: ThemeColorId | undefined;
		scheme: ThemeScheme;
		disabled?: boolean;
		onApply: (reference: ThemeReference) => void;
	}

	let { options, selected, scheme, disabled = false, onApply }: Props = $props();

	function moveFocus(event: KeyboardEvent & { currentTarget: HTMLElement }, index: number) {
		const rtl = document.documentElement.dir === 'rtl';
		const step =
			event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
				? 1
				: event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
					? -1
					: 0;
		if (!step) return;
		event.preventDefault();
		const next = options[(index + step + options.length) % options.length];
		if (!next) return;
		event.currentTarget.parentElement
			?.querySelector<HTMLElement>(`[data-theme-color="${next.color.id}"]`)
			?.focus();
	}
</script>

<div class="space-y-3">
	<div>
		<h3 id="theme-library-color-heading" class="text-sm font-medium">
			{m.theme_library_color_heading()}
		</h3>
		{#if !selected}
			<p id="theme-library-color-note" class="mt-0.5 text-sm text-muted-foreground">
				{m.theme_library_color_custom_note()}
			</p>
		{/if}
	</div>
	<div
		class="flex flex-wrap gap-2"
		role="radiogroup"
		aria-labelledby="theme-library-color-heading"
		aria-describedby={selected ? undefined : 'theme-library-color-note'}
	>
		{#each options as { color, reference }, index (color.id)}
			{@const current = color.id === selected}
			<button
				type="button"
				role="radio"
				aria-checked={current}
				tabindex={current || (index === 0 && !selected) ? 0 : -1}
				data-theme-color={color.id}
				{disabled}
				onclick={() => {
					if (!current) onApply(reference);
				}}
				onkeydown={(event) => moveFocus(event, index)}
				class={[
					'flex min-h-11 items-center gap-2 rounded-full border bg-card ps-1.5 pe-3.5 text-sm transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
					current
						? 'border-foreground/70 ring-1 ring-foreground/70'
						: 'border-border enabled:hover:border-foreground/30'
				]}
			>
				<span
					class="grid size-7 shrink-0 place-items-center rounded-full"
					style:background={color.schemes[scheme].actionFocal}
					style:color={color.schemes[scheme].actionFocalInk}
					aria-hidden="true"
				>
					{#if current}
						<ThemeIcon role="check" class="size-3.5" />
					{/if}
				</span>
				{color.name}
			</button>
		{/each}
	</div>
</div>
