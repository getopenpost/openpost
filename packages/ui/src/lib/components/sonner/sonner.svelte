<script lang="ts">
	import { Toaster as SonnerToaster, type ToasterProps as SonnerProps } from 'svelte-sonner';
	import { mode } from 'mode-watcher';
	import { ProtectedIcon, ThemeIcon } from '../../themes/icons/index.js';

	let { ...restProps }: SonnerProps = $props();
</script>

<SonnerToaster
	data-slot="toaster"
	theme={mode.current}
	class="toaster group"
	offset={{ bottom: 'calc(var(--toast-bottom-clearance, 0px) + 24px)' }}
	mobileOffset={{
		top: 'calc(env(safe-area-inset-top, 0px) + 4rem)',
		bottom: 'calc(var(--toast-bottom-clearance, 0px) + 16px)'
	}}
	style="--normal-bg: var(--popover); --normal-text: var(--popover-foreground); --normal-border: var(--border);"
	{...restProps}
>
	{#snippet loadingIcon()}<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />{/snippet}
	{#snippet successIcon()}<ProtectedIcon icon="success" class="size-4" />{/snippet}
	{#snippet errorIcon()}<ProtectedIcon icon="error" class="size-4" />{/snippet}
	{#snippet infoIcon()}<ProtectedIcon icon="info" class="size-4" />{/snippet}
	{#snippet warningIcon()}<ProtectedIcon icon="warning" class="size-4" />{/snippet}
</SonnerToaster>

<style>
	/* Undo has to be there while the hand is still near. */
	:global([data-sonner-toaster] [data-sonner-toast]) {
		transition:
			transform 240ms cubic-bezier(0.16, 1, 0.3, 1),
			opacity 240ms cubic-bezier(0.16, 1, 0.3, 1),
			height 240ms cubic-bezier(0.16, 1, 0.3, 1),
			box-shadow 200ms;
	}

	/* Custom messages are not styled below, so the font is set for all of them here. */
	:global([data-sonner-toaster][data-x-position]) {
		font-family: inherit;
	}

	/* One quiet surface for every message. The icon carries the tone. */
	:global([data-sonner-toast][data-styled='true']) {
		padding: 0.625rem 0.75rem;
		box-shadow: var(--shadow-md);
	}

	:global([data-sonner-toast][data-styled='true']) :global([data-title]) {
		font-weight: 500;
	}

	:global([data-sonner-toaster] [data-sonner-toast][data-styled='true'] [data-description]) {
		color: var(--muted-foreground);
	}

	:global([data-sonner-toast][data-type='success'] [data-icon]) {
		color: var(--success-foreground);
	}

	:global([data-sonner-toast][data-type='warning'] [data-icon]) {
		color: var(--warning-foreground);
	}

	:global([data-sonner-toast][data-type='error'] [data-icon]) {
		color: var(--destructive);
	}

	/* The close button sits in the row instead of hanging off the corner. */
	:global([data-sonner-toaster] [data-sonner-toast][data-styled='true'] [data-close-button]) {
		position: static;
		order: 1;
		flex-shrink: 0;
		transform: none;
		border: 0;
		background: transparent;
		color: var(--muted-foreground);
	}

	:global([data-sonner-toaster] [data-sonner-toast][data-styled='true'] [data-close-button]:hover) {
		background: var(--accent);
		color: var(--accent-foreground);
	}

	@media (max-width: 600px) {
		:global([data-sonner-toaster][data-x-position]) {
			left: var(--mobile-offset-left);
			right: var(--mobile-offset-right);
			width: auto;
			transform: none !important;
			transition: none;
		}

		:global([data-sonner-toaster][data-x-position] [data-sonner-toast]) {
			width: 100%;
		}
	}
</style>
