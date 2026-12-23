<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { IconComponent } from '#lib/component-types.ts';
	import { Button } from '@openpost/ui/components/button';
	import DitherField from '#lib/components/dither/dither-field.svelte';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	type IconProps =
		| {
				/** Custom or protected icon component to display */
				icon: IconComponent;
				themeIconRole?: never;
		  }
		| {
				icon?: never;
				/** Semantic icon role resolved from the active organization theme */
				themeIconRole: ThemeIconRole;
		  };

	type Props = IconProps & {
		/** Main title text */
		title: string;
		/** Description text */
		description?: string;
		/** Primary action button text */
		actionLabel?: string;
		/** Primary action button callback */
		onAction?: () => void;
		/** Optional href for the action button (instead of onAction) */
		actionHref?: string;
		/** A small drawing of what will be here, in place of the icon. Decorative. */
		picture?: Snippet;
		/** `dashed` marks a place that takes a drop. The others sit straight on the page. */
		variant?: 'default' | 'dashed' | 'muted';
		/** `sm` for panels and popovers, `lg` when nothing else is on the page */
		size?: 'sm' | 'md' | 'lg';
		/** Heading level within the surrounding page hierarchy */
		headingLevel?: 2 | 3 | 4;
	};

	let {
		icon: Icon,
		themeIconRole,
		title,
		description,
		actionLabel,
		onAction,
		actionHref,
		picture,
		variant = 'default',
		size = 'md',
		headingLevel = 2
	}: Props = $props();

	const paddingClasses = {
		sm: 'gap-3 py-6',
		md: 'gap-5 py-14',
		lg: 'gap-5 py-20'
	};
</script>

<div
	data-slot="empty-state"
	class={[
		'empty-state flex flex-col items-center rounded-lg px-4 text-center',
		variant === 'dashed' && 'border border-dashed',
		paddingClasses[size]
	]}
>
	{#if picture}
		<div class="empty-state-picture max-w-full" aria-hidden="true">{@render picture()}</div>
	{:else}
		<div
			data-slot="empty-state-symbol"
			class={[
				'empty-state-picture relative flex h-[var(--theme-empty-symbol-height,3rem)] w-[var(--theme-empty-symbol-width,3rem)] max-w-full shrink-0 items-center justify-center rounded-md bg-[var(--theme-empty-symbol-background,var(--muted))]',
				size === 'sm' && 'empty-state-symbol-sm'
			]}
		>
			<DitherField />
			<span class="relative flex size-11 items-center justify-center rounded-lg border bg-card">
				{#if themeIconRole}
					<ThemeIcon role={themeIconRole} class="size-5 text-foreground" />
				{:else if Icon}
					<Icon class="size-5 text-foreground" />
				{/if}
			</span>
		</div>
	{/if}
	<div class="max-w-sm min-w-0">
		<svelte:element
			this={`h${headingLevel}`}
			class={['font-semibold text-balance', size === 'sm' ? 'text-sm' : 'text-base leading-6']}
		>
			{title}
		</svelte:element>
		{#if description}
			<p class="mt-1 text-sm leading-5 text-pretty text-muted-foreground">{description}</p>
		{/if}
	</div>
	{#if actionLabel && actionHref}
		<Button href={actionHref} size={size === 'sm' ? 'sm' : 'default'} variant="outline"
			>{actionLabel}</Button
		>
	{:else if actionLabel && onAction}
		<Button onclick={onAction} size={size === 'sm' ? 'sm' : 'default'} variant="outline"
			>{actionLabel}</Button
		>
	{/if}
</div>

<style>
	:global([data-theme-decoration='dither']) .empty-state-symbol-sm {
		--theme-empty-symbol-width: 7.5rem;
		--theme-empty-symbol-height: 4rem;
	}
	.empty-state-picture {
		transition:
			opacity 240ms,
			translate 320ms cubic-bezier(0.16, 1, 0.3, 1);
		@starting-style {
			opacity: 0;
			translate: 0 0.5rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.empty-state-picture {
			@starting-style {
				translate: none;
			}
		}
	}
</style>
