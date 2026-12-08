<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import {
		getTimezoneLabel,
		timezoneOptions,
		type TimezoneOption
	} from '#lib/settings/settings-data.ts';

	let {
		id,
		value = $bindable('UTC'),
		disabled = false,
		triggerClass = 'w-full',
		onchange
	}: {
		id: string;
		value?: string;
		disabled?: boolean;
		triggerClass?: string;
		onchange?: (value: string) => void;
	} = $props();

	const groupedTimezones = $derived.by(() => {
		const groups: Record<string, TimezoneOption[]> = {};
		for (const option of timezoneOptions(value, getLocaleTag())) {
			(groups[option.group] ??= []).push(option);
		}
		return groups;
	});
</script>

<Select.Root
	type="single"
	{value}
	{disabled}
	onValueChange={(next) => {
		value = next;
		onchange?.(next);
	}}
>
	<Select.Trigger {id} class={triggerClass}>
		{getTimezoneLabel(value, getLocaleTag())}
	</Select.Trigger>
	<Select.Content class="max-h-80 overflow-y-auto">
		{#each Object.entries(groupedTimezones) as [group, values] (group)}
			<Select.Group>
				<Select.GroupHeading class="text-xs">{group}</Select.GroupHeading>
				{#each values as option (option.value)}
					<Select.Item value={option.value}>{option.label}</Select.Item>
				{/each}
			</Select.Group>
		{/each}
	</Select.Content>
</Select.Root>
