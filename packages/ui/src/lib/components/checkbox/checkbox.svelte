<script lang="ts">
	import { Checkbox as CheckboxPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		checked = $bindable(false),
		indeterminate = $bindable(false),
		class: className,
		...restProps
	}: WithoutChildrenOrChild<CheckboxPrimitive.RootProps> = $props();
</script>

<CheckboxPrimitive.Root
	bind:ref
	data-slot="checkbox"
	data-cuelume-toggle="toggle"
	class={cn(
		'peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-field-border bg-field text-transparent shadow-xs transition-[background-color,border-color,box-shadow,color] outline-none not-data-unchecked:border-navigation-active not-data-unchecked:bg-navigation-active not-data-unchecked:text-navigation-active-foreground group-has-disabled/field:opacity-50 after:absolute after:-inset-x-3 after:-inset-y-2 hover:border-ring/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-field-border aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-navigation-active dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
		className
	)}
	bind:checked
	bind:indeterminate
	{...restProps}
>
	{#snippet children({ checked, indeterminate })}
		<div
			data-slot="checkbox-indicator"
			class="checkbox-mark grid place-content-center text-current [&>svg]:size-3.5"
		>
			{#if indeterminate}
				<ThemeIcon role="remove" />
			{:else if checked}
				<ThemeIcon role="check" />
			{/if}
		</div>
	{/snippet}
</CheckboxPrimitive.Root>

<style>
	/* The tick is drawn from its short stroke to its long one. Clearing it is instant. */
	.checkbox-mark > :global(svg) {
		transition: clip-path 200ms cubic-bezier(0.16, 1, 0.3, 1);
		clip-path: inset(-1px);
	}
	@starting-style {
		.checkbox-mark > :global(svg) {
			clip-path: inset(-1px 100% -1px -1px);
		}
	}
	@media (forced-colors: none) {
		@scope ([data-theme-id='dither-orange']) to ([data-theme-id]) {
			:global([data-slot='checkbox']:enabled:active:not([data-readonly], [aria-invalid='true'])) {
				border-color: var(--ring);
				transition-duration: var(--theme-motion-press-duration);
				transition-timing-function: var(--theme-motion-press-easing);
			}
		}
	}
</style>
