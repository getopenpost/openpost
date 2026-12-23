<!-- One thing to record: its switch, then its device or what to do when it is blocked. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Switch } from '@openpost/ui/components/switch';

	let {
		label,
		checked,
		disabled = false,
		problem = '',
		icon,
		children,
		recover,
		onchange
	}: {
		label: string;
		checked: boolean;
		disabled?: boolean;
		problem?: string;
		icon: Snippet;
		/** The device picker or state, shown while the source is on. */
		children: Snippet;
		/** The way out of `problem`. */
		recover?: Snippet;
		onchange: (checked: boolean) => void;
	} = $props();
	const id = $props.id();
</script>

<div class="flex min-w-0 flex-col gap-2 p-3 sm:min-h-28 sm:p-4" role="group" aria-label={label}>
	<div class="flex min-h-8 items-center gap-2.5">
		<span
			class={['shrink-0 [&_svg]:size-4.5', checked ? 'text-foreground' : 'text-muted-foreground']}
			aria-hidden="true">{@render icon()}</span
		>
		<label
			for={id}
			class={[
				'min-w-0 flex-1 text-sm font-medium wrap-anywhere',
				disabled ? 'text-muted-foreground' : 'cursor-pointer'
			]}>{label}</label
		>
		<Switch {id} {checked} {disabled} onCheckedChange={onchange} />
	</div>
	{#if problem}
		<div role="status" class="space-y-2 text-xs leading-relaxed text-muted-foreground">
			<p class="wrap-anywhere">{problem}</p>
			{#if recover}{@render recover()}{/if}
		</div>
	{:else if checked}
		{@render children()}
	{/if}
</div>
