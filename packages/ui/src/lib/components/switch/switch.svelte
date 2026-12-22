<script lang="ts">
	import { Switch as SwitchPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';

	let {
		ref = $bindable(null),
		checked = $bindable(false),
		class: className,
		...restProps
	}: WithoutChildrenOrChild<SwitchPrimitive.RootProps> = $props();
</script>

<SwitchPrimitive.Root
	bind:ref
	bind:checked
	data-slot="switch"
	data-cuelume-toggle="toggle"
	class={cn(
		'peer group/switch relative inline-flex h-5.5 w-9.5 shrink-0 items-center rounded-full border border-field-border bg-field transition-[background-color,border-color,box-shadow] [transition-duration:var(--theme-duration-normal)] outline-none after:absolute after:-inset-3 hover:border-ring/60 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-navigation-active data-[state=checked]:bg-navigation-active',
		className
	)}
	{...restProps}
>
	<SwitchPrimitive.Thumb data-slot="switch-thumb" class="switch-thumb" />
</SwitchPrimitive.Root>

<style>
	/* The thumb stretches toward where it is going while held, then settles there. */
	:global(.switch-thumb) {
		position: absolute;
		inset-block-start: 50%;
		inset-inline-start: 3px;
		width: 14px;
		height: 14px;
		border-radius: 999px;
		background: var(--muted-foreground);
		pointer-events: none;
		transform: translateY(-50%);
		transition:
			inset-inline-start 200ms cubic-bezier(0.34, 1.4, 0.64, 1),
			width 160ms cubic-bezier(0.16, 1, 0.3, 1),
			background-color var(--theme-duration-normal);
	}
	:global(.switch-thumb[data-state='checked']) {
		inset-inline-start: calc(100% - 17px);
		background: var(--navigation-active-foreground);
	}
	:global([data-slot='switch']:enabled:active > .switch-thumb) {
		width: 18px;
	}
	:global([data-slot='switch']:enabled:active > .switch-thumb[data-state='checked']) {
		inset-inline-start: calc(100% - 21px);
	}
	@media (forced-colors: active) {
		:global(.switch-thumb) {
			background: ButtonText;
		}
	}
</style>
