<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import {
		ProtectedIcon,
		ThemeIcon,
		type ProtectedIconRole
	} from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';

	type NoticeTone = 'error' | 'success' | 'warning' | 'info';

	interface Props {
		tone?: NoticeTone;
		size?: 'default' | 'compact';
		label?: string;
		message?: string;
		children?: Snippet;
		actions?: Snippet;
		onDismiss?: () => void;
		dismissLabel?: string;
		class?: string;
	}

	let {
		tone = 'info',
		size = 'default',
		label,
		message,
		children,
		actions,
		onDismiss,
		dismissLabel = 'Dismiss',
		class: className
	}: Props = $props();

	const protectedIcon = $derived<ProtectedIconRole>(
		tone === 'error'
			? 'error'
			: tone === 'success'
				? 'success'
				: tone === 'warning'
					? 'warning'
					: 'info'
	);
	const toneClass = $derived(
		tone === 'error'
			? 'border-action-destructive-foreground/20 bg-action-destructive text-action-destructive-foreground'
			: tone === 'success'
				? 'border-success-foreground/20 bg-success text-success-foreground'
				: tone === 'warning'
					? 'border-warning-foreground/25 bg-warning text-warning-foreground'
					: 'border-info-foreground/20 bg-info text-info-foreground'
	);
</script>

<div
	data-slot="inline-notice"
	class={cn(
		'flex items-center gap-3 rounded-md border text-sm',
		actions && 'flex-wrap',
		onDismiss && !actions && '@container/notice flex-wrap',
		size === 'compact' ? 'gap-2 px-2.5 py-1.5 text-xs' : 'px-3 py-2.5',
		toneClass,
		className
	)}
	role={tone === 'error' ? 'alert' : 'status'}
	aria-live={tone === 'error' ? 'assertive' : 'polite'}
	aria-label={label}
>
	<div
		class={[
			'flex min-w-0 flex-1 items-start gap-3 @max-[13rem]/notice:contents',
			// Buttons drop to their own line before they squeeze the words.
			actions && (size === 'compact' ? 'basis-40' : 'basis-56')
		]}
	>
		<ProtectedIcon icon={protectedIcon} class="mt-0.5 size-4 shrink-0" />
		<div
			class="min-w-0 flex-1 leading-5 wrap-anywhere @max-[13rem]/notice:order-last @max-[13rem]/notice:basis-full"
		>
			{#if message}{message}{/if}
			{#if children}{@render children()}{/if}
		</div>
	</div>
	{#if actions}
		<div class="ms-auto flex max-w-full flex-wrap items-center justify-end gap-2">
			{@render actions()}
		</div>
	{/if}
	{#if onDismiss}
		<Button
			variant="ghost"
			size="icon-sm"
			class="-my-1 -me-1 shrink-0 text-current hover:text-current @max-[13rem]/notice:ms-auto"
			onclick={onDismiss}
			aria-label={dismissLabel}
		>
			<ThemeIcon role="close" class="size-4" />
		</Button>
	{/if}
</div>
