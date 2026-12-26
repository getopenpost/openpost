<script lang="ts">
	import { Input } from '@openpost/ui/components/input';
	import type { ComponentProps } from 'svelte';
	import { cn } from '#lib/utils.ts';

	/** The one answer a short dialog asks for, set as large as the thing it names. */
	let {
		value = $bindable(''),
		ref = $bindable(null),
		ghost = '',
		type = 'text',
		class: className,
		...restProps
	}: Omit<ComponentProps<typeof Input>, 'files'> & {
		value?: string;
		/** Text to copy. What is still missing shows faintly after the caret. */
		ghost?: string;
	} = $props();

	/** Letter case only stops mattering for email addresses. */
	const fold = (text: string) => (type === 'email' ? text.toLowerCase() : text);
	const missing = $derived(fold(ghost).startsWith(fold(value)) ? ghost.slice(value.length) : '');
</script>

<div class="headline-input">
	{#if missing}
		<span class="ghost text-xl font-semibold" aria-hidden="true"
			><span class="invisible">{value}</span>{missing}</span
		>
	{/if}
	<Input
		bind:ref
		bind:value
		{type}
		class={cn(
			'h-auto rounded-none border-0 bg-transparent px-0 pt-0 pb-2 text-xl font-semibold hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0 aria-invalid:ring-0 dark:aria-invalid:ring-0 [@media(pointer:coarse)]:text-xl',
			className
		)}
		{...restProps}
	/>
	<span class="rule" aria-hidden="true"></span>
</div>

<style>
	.headline-input {
		position: relative;
		border-bottom: 1px solid var(--field-border);
	}
	/* Sits on the input's own text box, so typing covers it letter by letter. */
	.ghost {
		position: absolute;
		inset: 0;
		display: flex;
		align-items: center;
		padding-bottom: 0.5rem;
		overflow: hidden;
		white-space: pre;
		color: var(--muted-foreground);
		opacity: 0.55;
		pointer-events: none;
	}
	/* The rule draws from the start of the text, where the caret is. */
	.rule {
		position: absolute;
		inset: auto 0 -1px;
		height: 2px;
		background: var(--ring);
		transform: scaleX(0);
		transform-origin: 0 50%;
		transition: transform 280ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	:global([dir='rtl']) .rule {
		transform-origin: 100% 50%;
	}
	.headline-input:focus-within .rule,
	.headline-input:has(:global([aria-invalid='true'])) .rule {
		transform: none;
	}
	.headline-input:has(:global([aria-invalid='true'])) .rule {
		background: var(--destructive);
	}
	/* The rule carries focus, so the shared outline for text fields would double it. */
	.headline-input :global(input:focus-visible) {
		outline: none;
	}
	@media (forced-colors: active) {
		.headline-input :global(input:focus-visible) {
			outline: 2px solid Highlight;
		}
	}
</style>
