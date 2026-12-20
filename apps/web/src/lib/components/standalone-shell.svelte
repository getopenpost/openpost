<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import Logo from '#lib/components/Logo.svelte';
	import { Card, CardContent, CardDescription, CardHeader } from '@openpost/ui/components/card';
	import { DitherWave } from '@openpost/ui/components/dither';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { cn } from '#lib/utils.ts';

	interface Props {
		title: string;
		description?: string;
		icon?: Snippet;
		children?: Snippet;
		maxWidth?: 'md' | 'lg';
		logoHref?: string | null;
		loading?: boolean;
		loadingLabel?: string;
		class?: string;
	}

	let {
		title,
		description,
		icon,
		children,
		maxWidth = 'md',
		logoHref = null,
		loading = false,
		loadingLabel = 'Loading',
		class: className
	}: Props = $props();

	const widthClass = $derived(maxWidth === 'lg' ? 'max-w-lg' : 'max-w-md');
</script>

<!-- Grid tracks size to their content, so a long localized string could push the
card past the viewport on narrow phones. Keep the single track shrinkable. -->
<main
	data-slot="standalone-shell"
	class="grid w-full grid-cols-[minmax(0,1fr)] place-items-center px-[min(1rem,5vw)] sm:px-6"
	style="min-height: 100dvh; padding-top: max(3rem, calc(env(safe-area-inset-top) + 1.5rem)); padding-bottom: max(3rem, calc(env(safe-area-inset-bottom) + 1.5rem));"
>
	<div class={cn('flex w-full flex-col items-center gap-4 sm:gap-6', widthClass, className)}>
		<div class="relative flex w-full justify-center">
			{#if !appBranding.profile.logo?.url}
				<div class="brand-wave"><DitherWave /></div>
			{/if}
			{#if logoHref}
				<a
					href={resolve(logoHref as '/')}
					class="inline-flex size-16 items-center justify-center rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
					aria-label={appBranding.profile.display_name}
				>
					<Logo width={64} height={50} decorative />
				</a>
			{:else}
				<div class="flex size-16 items-center justify-center" aria-hidden="true">
					<Logo width={64} height={50} decorative />
				</div>
			{/if}
		</div>
		<Card class="w-full gap-0 py-0">
			<CardHeader
				class="gap-2 px-[min(1rem,5vw)] pt-5 pb-4 text-center wrap-anywhere sm:px-6 sm:pt-6"
			>
				{#if icon}
					<div
						class="mx-auto mb-1 flex size-12 items-center justify-center rounded-lg bg-primary/10 text-primary"
						aria-hidden="true"
					>
						{@render icon()}
					</div>
				{/if}
				<!-- Error pages focus the heading programmatically; it is not a control. -->
				<h1 class="text-lg/6 font-semibold tracking-tight text-balance focus:outline-none">
					{title}
				</h1>
				{#if description}
					<CardDescription class="mx-auto max-w-[48ch] text-sm/5 text-pretty">
						{description}
					</CardDescription>
				{/if}
			</CardHeader>

			{#if loading || children}
				<CardContent class="min-w-0 px-[min(1rem,5vw)] pb-5 sm:px-6 sm:pb-6">
					{#if loading}
						<div
							data-slot="standalone-loading"
							class="space-y-3"
							role="status"
							aria-live="polite"
							aria-busy="true"
						>
							<Skeleton class="h-14 w-full rounded-md" />
							<Skeleton class="h-4 w-4/5" />
							<Skeleton class="h-10 w-full rounded-md" />
							<span class="sr-only">{loadingLabel}</span>
						</div>
					{:else}
						{@render children?.()}
					{/if}
				</CardContent>
			{/if}
		</Card>
	</div>
</main>

<style>
	.brand-wave {
		display: none;
	}

	@scope ([data-theme-id='dither-orange']) to ([data-theme-id]) {
		/* Keep the action label clear when the wave already frames the form. */
		main :global([data-dither-button][data-action-intent])::before {
			background: linear-gradient(90deg, currentColor, transparent 30% 70%, currentColor);
		}

		.brand-wave {
			display: block;
			position: absolute;
			pointer-events: none;
			inset: 0;
			margin-block: auto;
			max-height: 38px;
			color: var(--action-focal);
			opacity: 0.6;
			mask-image: linear-gradient(
				to right,
				transparent,
				black 18%,
				black calc(50% - 60px),
				transparent calc(50% - 36px),
				transparent calc(50% + 36px),
				black calc(50% + 60px),
				black 82%,
				transparent
			);
		}
	}
</style>
