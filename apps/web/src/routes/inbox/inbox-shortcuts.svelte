<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import * as Dialog from '@openpost/ui/components/dialog';

	let { open = $bindable(), followUp = false }: { open: boolean; followUp?: boolean } = $props();

	const rows = $derived([
		{ label: m.inbox_shortcut_move(), keys: ['j', 'k'] },
		{ label: m.engagement_reply(), keys: ['r'] },
		{ label: m.engagement_send_reply(), keys: ['mod+enter'] },
		{ label: m.common_done(), keys: ['e'] },
		...(followUp ? [{ label: m.engagement_follow_up_flag(), keys: ['f'] }] : []),
		{ label: m.preview_history(), keys: ['h'] },
		{ label: m.common_undo(), keys: ['u'] },
		{ label: m.inbox_open_conversation(), keys: ['enter'] },
		{ label: m.common_back(), keys: ['escape'] },
		{ label: m.common_keyboard_shortcuts(), keys: ['?'] }
	]);
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.common_keyboard_shortcuts()}</Dialog.Title>
		</Dialog.Header>
		<dl class="divide-y text-sm">
			{#each rows as row (row.label)}
				<div class="flex min-h-9 items-center justify-between gap-4">
					<dt>{row.label}</dt>
					<dd class="flex gap-1">
						{#each row.keys as key (key)}
							<kbd
								class="min-w-6 rounded-sm border bg-muted px-1.5 py-0.5 text-center text-xs text-muted-foreground"
								>{formatShortcut(key)}</kbd
							>
						{/each}
					</dd>
				</div>
			{/each}
		</dl>
	</Dialog.Content>
</Dialog.Root>
