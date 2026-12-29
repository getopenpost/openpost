<script lang="ts">
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		name,
		handle,
		platform,
		avatarUrl,
		waiting = false,
		disabled = false,
		onback,
		ondone,
		onreopen,
		actions,
		primary
	}: {
		name: string;
		handle?: string;
		platform: string;
		avatarUrl?: string;
		/** Still in the queue. Done takes it out, and the same place puts it back. */
		waiting?: boolean;
		disabled?: boolean;
		/** Only where the conversation covers the list. */
		onback?: () => void;
		ondone?: () => void;
		onreopen?: () => void;
		actions?: Snippet;
		/** Takes the place of Done, where there is no queue. */
		primary?: Snippet;
	} = $props();
</script>

<header class="flex min-h-16 shrink-0 items-center gap-2 border-b px-3 md:px-4">
	{#if onback}
		<Button
			variant="ghost"
			size="icon"
			class="-ms-1.5 shrink-0"
			aria-label={m.inbox_back()}
			onclick={onback}
		>
			<ThemeIcon role="arrow-left" class="size-5" />
		</Button>
	{/if}
	<SocialAccountAvatar {name} {platform} {avatarUrl} class="shrink-0 max-[23rem]:hidden" />
	<div class="ms-1 min-w-0 flex-1">
		<h2 dir="auto" class="truncate text-ui-start text-sm leading-5 font-semibold">{name}</h2>
		<p dir="auto" class="truncate text-ui-start text-xs leading-4 text-muted-foreground">
			{#if handle && handle !== name}{handle} ·&nbsp;{/if}{getPlatformName(platform)}
		</p>
	</div>
	<div class="flex shrink-0 items-center gap-1">
		{@render actions?.()}
		{#if primary}
			{@render primary()}
		{:else if waiting}
			<Tip label={m.common_done()} shortcut={formatShortcut('e')}>
				{#snippet trigger(props)}
					<Button
						{...props}
						variant="outline"
						size="sm"
						class="ms-1 max-[23rem]:min-w-11 max-[23rem]:px-2 min-[23rem]:max-md:px-3.5 [@media(pointer:coarse)]:min-h-11"
						aria-keyshortcuts="e"
						{disabled}
						onclick={ondone}
					>
						<ThemeIcon role="check" class="size-4" /><span class="max-[23rem]:sr-only">
							{m.common_done()}
						</span>
					</Button>
				{/snippet}
			</Tip>
		{:else}
			<Button
				variant="ghost"
				size="sm"
				class="ms-1 text-muted-foreground max-[23rem]:min-w-11 [@media(pointer:coarse)]:min-h-11"
				{disabled}
				onclick={onreopen}
			>
				<ThemeIcon role="mail" class="size-4" /><span class="max-[23rem]:sr-only">
					{m.engagement_mark_unread()}
				</span>
			</Button>
		{/if}
	</div>
</header>
