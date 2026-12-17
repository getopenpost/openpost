<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { releases } from '#lib/stores/releases.svelte.ts';

	let { mobile = false, collapsed = false }: { mobile?: boolean; collapsed?: boolean } = $props();
</script>

{#if releases.unread}
	<div
		class={mobile
			? 'flex items-center border-b bg-action-focal/5 px-2 md:hidden'
			: 'hidden items-center rounded-lg bg-action-focal/8 md:flex'}
	>
		<Button
			variant="ghost"
			class="min-w-0 flex-1 gap-2 px-2 md:h-9 {collapsed ? '' : 'justify-start'}"
			aria-label={collapsed ? m.release_whats_new() : undefined}
			onclick={() => releases.show()}
		>
			<ThemeIcon role="launch" class="size-4 text-action-focal" />
			{#if !collapsed}
				<span class="truncate">{m.release_whats_new()}</span>
				<span class="text-xs font-normal text-muted-foreground" dir="ltr"
					>v{releases.history[0].version}</span
				>
			{/if}
		</Button>
		{#if !collapsed}
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={m.release_dismiss()}
				onclick={() => releases.dismiss()}
			>
				<ThemeIcon role="close" class="size-3.5 text-muted-foreground" />
			</Button>
		{/if}
	</div>
{/if}
