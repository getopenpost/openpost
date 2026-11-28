<script lang="ts">
	/** Editor-density on/off switch (role="switch"). Enable and bypass states use this, never an accent pill. */
	import { cn } from '$lib/utils';

	let {
		label,
		checked,
		disabled = false,
		describedBy,
		class: className = '',
		onchange
	}: {
		/** Accessible name. */
		label: string;
		/** Null when a multi-selection is mixed. */
		checked: boolean | null;
		disabled?: boolean;
		describedBy?: string;
		class?: string;
		onchange: (checked: boolean) => void;
	} = $props();
</script>

<button
	type="button"
	role="switch"
	aria-checked={checked === null ? 'mixed' : checked}
	aria-label={label}
	aria-describedby={describedBy}
	title={label}
	{disabled}
	class={cn(
		'group relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-45 aria-checked:border-transparent aria-checked:bg-[var(--video-editor-primary)] [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-3.5',
		className
	)}
	data-editor-switch
	onclick={() => onchange(checked !== true)}
>
	<span
		aria-hidden="true"
		class={cn(
			'absolute start-0.5 size-2.5 rounded-full bg-[var(--video-editor-muted)] transition-transform group-aria-checked:bg-[var(--video-editor-primary-text)] motion-reduce:transition-none',
			checked === true && 'translate-x-3 rtl:-translate-x-3',
			checked === null && 'translate-x-1.5 rtl:-translate-x-1.5'
		)}
	></span>
</button>
