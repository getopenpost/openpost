<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	let {
		value,
		options,
		onchange,
		id,
		label,
		describedby,
		disabled = false
	}: {
		value: string;
		options: { value: string; label: string }[];
		onchange: (value: string) => void;
		id?: string;
		label?: string;
		describedby?: string;
		disabled?: boolean;
	} = $props();
</script>

<Select.Root {value} onValueChange={onchange} {disabled}>
	<Select.Trigger {id} aria-label={label} aria-describedby={describedby} class="w-full min-w-0"
		><span class="truncate">{options.find((option) => option.value === value)?.label ?? value}</span
		></Select.Trigger
	>
	<Select.Content
		>{#each options as option (option.value)}<Select.Item value={option.value}
				>{option.label}</Select.Item
			>{/each}</Select.Content
	>
</Select.Root>
