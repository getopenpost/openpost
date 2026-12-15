<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	import type { CommentTriageFilter } from '@openpost/query-catalog';
	import { m } from '#lib/paraglide/messages.js';
	let {
		value,
		onchange
	}: {
		value: CommentTriageFilter | undefined;
		onchange: (filter: CommentTriageFilter | undefined) => void;
	} = $props();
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

<div class="grid gap-1.5">
	<span id="comment-label-filter" class="text-xs font-medium text-muted-foreground"
		>{m.engagement_triage_filter()}</span
	>
	<Select.Root value={value ?? 'all'} onValueChange={select}>
		<Select.Trigger class="h-11 w-full text-sm sm:h-9" aria-labelledby="comment-label-filter">
			{value ? labels[value] : m.common_all()}
		</Select.Trigger>
		<Select.Content>
			<Select.Item value="all">{m.common_all()}</Select.Item>
			{#each Object.entries(labels) as [key, label] (key)}
				<Select.Item value={key}>{label}</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>
</div>
