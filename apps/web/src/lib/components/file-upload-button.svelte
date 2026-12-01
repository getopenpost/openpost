<!-- An outline button that opens the file chooser; replaces the browser's raw file input. -->
<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import { buttonVariants } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';

	let {
		id,
		label,
		accept,
		busy = false,
		disabled = false,
		ariaLabel,
		ariaDescribedBy,
		class: className = '',
		onfile
	}: {
		id?: string;
		label: string;
		accept: string;
		busy?: boolean;
		disabled?: boolean;
		/** Names the file input when a separate field label describes it; defaults to the button text. */
		ariaLabel?: string;
		ariaDescribedBy?: string;
		class?: string;
		onfile: (file: File) => void;
	} = $props();
</script>

<!-- Shares the ordinary button's dither so upload actions match their neighbours. -->
<label
	data-dither-button
	data-action-intent="ordinary"
	aria-disabled={disabled || busy || undefined}
	use:ditherSurface={{ kind: 'button', interactive: true }}
	class={[
		buttonVariants({ variant: 'outline' }),
		'min-h-11 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
		disabled || busy ? 'pointer-events-none cursor-not-allowed opacity-50' : 'cursor-pointer',
		className
	]}
>
	{#if busy}
		<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
	{:else}
		<ThemeIcon role="upload" class="size-4" />
	{/if}
	{label}
	<Input
		{id}
		type="file"
		class="sr-only !size-px !min-h-0 !min-w-0 !p-0"
		{accept}
		disabled={disabled || busy}
		aria-label={ariaLabel}
		aria-describedby={ariaDescribedBy}
		onchange={(event) => {
			const file = event.currentTarget.files?.[0];
			event.currentTarget.value = '';
			if (file) onfile(file);
		}}
	/>
</label>
