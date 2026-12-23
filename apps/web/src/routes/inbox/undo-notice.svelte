<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { Button } from '@openpost/ui/components/button';

	let { message, onundo }: { message: string | undefined; onundo: () => void } = $props();
</script>

<!-- Beside the list, never over the reply being written. -->
<div role="status" class="pointer-events-none">
	{#if message}
		<div
			class="undo-notice pointer-events-auto flex min-h-11 items-center gap-2 rounded-lg border bg-popover ps-3.5 pe-1.5 text-sm text-popover-foreground shadow-md"
		>
			<span class="min-w-0 flex-1 truncate" dir="auto">{message}</span>
			<Button
				variant="ghost"
				size="sm"
				class="max-md:h-10"
				aria-keyshortcuts="u"
				onclick={onundo}
				aria-label={m.common_undo()}
			>
				{m.common_undo()}
				<kbd class="text-xs text-muted-foreground max-md:hidden" aria-hidden="true"
					>{formatShortcut('u')}</kbd
				>
			</Button>
		</div>
	{/if}
</div>
