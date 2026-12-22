<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { cn, getPlatformKey, getPlatformName } from '#lib/utils.ts';

	interface Props {
		name: string;
		platform: string;
		platformLabel?: string;
		avatarUrl?: string | null;
		handle?: string | null;
		detail?: string;
		size?: 'sm' | 'default' | 'lg';
		compactOnMobile?: boolean;
		showPlatform?: boolean;
		class?: string;
	}

	let {
		name,
		platform,
		platformLabel = '',
		avatarUrl = '',
		handle = undefined,
		detail = '',
		size = 'default',
		compactOnMobile = false,
		showPlatform = true,
		class: className = ''
	}: Props = $props();

	const platformName = $derived(platformLabel || getPlatformName(platform));
	const needsTextAttribution = $derived(getPlatformKey(platform) === 'youtube');
</script>

<span class={cn('flex min-w-0 items-center gap-2.5 text-start', className)} data-size={size}>
	<SocialAccountAvatar {name} {platform} {avatarUrl} {handle} {size} />
	{#if size === 'sm'}
		<span class="flex min-w-0 items-baseline gap-1.5">
			<TruncatedText text={name} class="font-medium" />
			{#if showPlatform || needsTextAttribution}
				<span
					data-slot="social-account-platform"
					class={cn(
						'shrink-0 text-xs text-muted-foreground',
						compactOnMobile && !needsTextAttribution && 'hidden sm:inline'
					)}>· {platformName}</span
				>
			{/if}
		</span>
	{:else}
		<span class="min-w-0">
			<TruncatedText text={name} class="text-sm font-medium" />
			<span
				data-slot="social-account-platform"
				class="block truncate text-xs text-muted-foreground"
			>
				{detail ? `${platformName} · ${detail}` : platformName}
			</span>
		</span>
	{/if}
</span>
