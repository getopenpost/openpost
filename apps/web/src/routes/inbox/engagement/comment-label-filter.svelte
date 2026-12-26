<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	import type { CommentTriageFilter } from '@openpost/query-catalog';
	import { m } from '#lib/paraglide/messages.js';
	import { getTextDirection } from '#lib/paraglide/runtime.js';
	let {
		value,
		onchange
	}: {
		value: CommentTriageFilter | undefined;
		onchange: (filter: CommentTriageFilter | undefined) => void;
	} = $props();
	const dir = getTextDirection();
	const filterOptions: readonly CommentTriageFilter[] = [
		'needs_reply',
		'leads',
		'questions',
		'support',
		'suspected_spam'
	];
	const labels = $derived({
		needs_reply: m.engagement_triage_reply(),
		leads: m.engagement_triage_leads(),
		questions: m.engagement_triage_questions(),
		support: m.preview_support(),
		suspected_spam: m.engagement_triage_spam()
	} satisfies Record<CommentTriageFilter, string>);
	function select(key: string) {
		onchange(filterOptions.find((option) => option === key));
	}
</script>

<div {dir} class="grid min-w-0 gap-1.5 wrap-anywhere">
	<span id="comment-label-filter" class="text-xs font-medium text-muted-foreground"
		>{m.engagement_triage_filter()}</span
	>
	<Select.Root value={value ?? 'all'} onValueChange={select}>
		<Select.Trigger
			class="h-auto! min-h-[var(--theme-control-height)] w-full min-w-0 gap-1 px-2 text-start text-sm whitespace-normal [@media(pointer:coarse)]:min-h-11"
			aria-labelledby="comment-label-filter"
		>
			{value ? labels[value] : m.common_all()}
		</Select.Trigger>
		<Select.Content {dir} class="max-w-[calc(100vw-1rem)] wrap-anywhere">
			<Select.Item value="all">{m.common_all()}</Select.Item>
			{#each Object.entries(labels) as [key, label] (key)}
				<Select.Item value={key}>{label}</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>
</div>
