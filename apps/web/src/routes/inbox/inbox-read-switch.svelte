<script lang="ts">
	import { segments } from '@openpost/ui/motion';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { cn } from '#lib/utils.ts';

	type View = 'unread' | 'all' | 'follow-up';
	let {
		view,
		includeFollowUp,
		onchange
	}: { view: View; includeFollowUp: boolean; onchange: (view: View) => void } = $props();

	const options = $derived([
		{ value: 'unread', label: m.inbox_read_filter_unread() },
		{ value: 'all', label: m.common_all() },
		...(includeFollowUp
			? [{ value: 'follow-up' as const, label: m.engagement_follow_up_filter() }]
			: [])
	] as const);
</script>

<div
	class="segments inline-flex max-w-full flex-wrap gap-0.5 rounded-md bg-muted p-0.5"
	{@attach segments}
	role="group"
	aria-label={m.grow_view_label()}
	data-testid="inbox-read-switch"
>
	{#each options as option (option.value)}
		<Button
			variant="ghost"
			size="sm"
			class={cn(
				'h-10 max-sm:px-2 sm:h-8',
				view === option.value ? 'text-foreground hover:bg-transparent' : 'text-muted-foreground'
			)}
			data-testid={option.value === 'follow-up' ? 'inbox-follow-up-filter' : undefined}
			aria-pressed={view === option.value}
			onclick={() => onchange(option.value)}>{option.label}</Button
		>
	{/each}
</div>
