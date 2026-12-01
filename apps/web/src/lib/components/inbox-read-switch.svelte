<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { cn } from '#lib/utils.ts';

	/** The read state an Inbox list shows. It sits beside search so the current view is never hidden in a popover. */
	let { unreadOnly, onchange }: { unreadOnly: boolean; onchange: (unreadOnly: boolean) => void } =
		$props();

	const options = $derived([
		{ value: true, label: m.inbox_read_filter_unread() },
		{ value: false, label: m.inbox_read_filter_all() }
	]);
</script>

<div
	class="inline-flex shrink-0 gap-0.5 rounded-md bg-muted p-0.5"
	role="group"
	aria-label={m.inbox_read_filter_label()}
	data-testid="inbox-read-switch"
>
	{#each options as option (option.value)}
		<Button
			variant="ghost"
			size="sm"
			class={cn(
				'h-10 sm:h-8',
				unreadOnly === option.value
					? 'bg-background text-foreground shadow-xs hover:bg-background'
					: 'text-muted-foreground'
			)}
			aria-pressed={unreadOnly === option.value}
			onclick={() => onchange(option.value)}>{option.label}</Button
		>
	{/each}
</div>
