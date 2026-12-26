<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { cn } from '#lib/utils.ts';

	interface Props {
		label: string;
		value?: string;
		placeholder?: string;
		/** Omit for live filtering. Applied searches submit on Enter outside IME composition. */
		onsubmit?: () => void;
		submitLabel?: string;
		onclear?: () => void;
		clearLabel?: string;
		/** A submitted query may still filter results after the field is emptied. */
		clearVisible?: boolean;
		class?: string;
	}

	let {
		label,
		value = $bindable(''),
		placeholder = label,
		onsubmit,
		submitLabel = label,
		onclear,
		clearLabel = m.posts_clear_search(),
		clearVisible,
		class: className
	}: Props = $props();

	const clearShown = $derived(clearVisible ?? value !== '');
	const fieldClass = $derived(cn('ps-9', onclear && clearShown && 'pe-10'));
</script>

{#snippet field()}
	<ThemeIcon
		role="search"
		class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
	/>
	<Input
		type="search"
		bind:value
		{placeholder}
		aria-label={label}
		class={fieldClass}
		onkeydown={(event) => {
			if (!onsubmit) return;
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				onsubmit?.();
			}
		}}
	/>
	{#if onclear && clearShown}
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="absolute end-0.5 top-1/2 -translate-y-1/2"
			aria-label={clearLabel}
			onclick={onclear}
		>
			<ThemeIcon role="close" class="size-4" />
		</Button>
	{/if}
{/snippet}

{#if onsubmit}
	<form
		class={cn('flex min-w-0 flex-1 gap-2', className)}
		onsubmit={(event) => {
			event.preventDefault();
			onsubmit?.();
		}}
	>
		<div class={cn('relative min-w-0 flex-1', onclear && 'list-search-field')}>
			{@render field()}
		</div>
		<Button type="submit" variant="outline" size="icon" aria-label={submitLabel}>
			<ThemeIcon role="search" />
		</Button>
	</form>
{:else}
	<div class={cn('relative min-w-0', onclear && 'list-search-field', className)}>
		{@render field()}
	</div>
{/if}

<style>
	.list-search-field :global(input::-webkit-search-cancel-button) {
		display: none;
	}
</style>
