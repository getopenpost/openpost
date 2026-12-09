<script lang="ts">
	import type { AppBrandingProfile } from '@openpost/query-catalog';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	interface Props {
		class?: string;
		width?: number;
		height?: number;
		showText?: boolean;
		decorative?: boolean;
		branding?: AppBrandingProfile;
	}

	let {
		class: className = '',
		width = 100,
		height = 28,
		showText = false,
		decorative = false,
		branding
	}: Props = $props();
	const size = $derived(Math.min(width, height));
	const profile = $derived(branding ?? appBranding.profile);
	let failed = $state<string[]>([]);
	const imageURL = $derived(
		profile.logo?.url && !failed.includes(profile.logo.url) ? profile.logo.url : undefined
	);
</script>

<div class="flex max-w-full min-w-0 items-center gap-2 {className}">
	{#if imageURL}
		<img
			src={imageURL}
			alt={decorative || showText ? '' : profile.display_name}
			aria-hidden={decorative ? 'true' : undefined}
			width={size}
			height={size}
			style:height={`${size}px`}
			style:max-width={`${size}px`}
			class="min-w-0 shrink-0 object-contain"
			onerror={() => {
				if (imageURL) failed = [...failed, imageURL];
			}}
		/>
	{:else}
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 128 128"
			width={size}
			height={size}
			role={decorative || showText ? undefined : 'img'}
			aria-label={decorative || showText ? undefined : profile.display_name}
			aria-hidden={decorative || showText ? 'true' : undefined}
			class="h-auto max-w-full shrink-0"
		>
			<g fill="var(--action-focal)">
				<path d="M24 4h36v28L32 60H4V24A20 20 0 0 1 24 4Z" />
				<path d="M68 4h36a20 20 0 0 1 20 20v36H96L68 32Z" />
				<path d="M4 68h28l28 28v28H24a20 20 0 0 1-20-20Z" />
				<path d="m68 96 28-28h28v36a20 20 0 0 1-20 20H68Z" />
			</g>
		</svg>
	{/if}
	{#if showText}
		<span
			class="truncate font-brand leading-none font-semibold tracking-[-0.02em] text-sidebar-foreground"
			>{profile.display_name}</span
		>
	{/if}
</div>
