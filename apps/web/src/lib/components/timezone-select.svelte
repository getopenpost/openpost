<script lang="ts">
	import AppSelect from './app-select.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { timezoneOptions } from '#lib/settings/settings-data.ts';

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

	const options = $derived(timezoneOptions(value, getLocaleTag()));
</script>

<AppSelect
	{id}
	{options}
	{disabled}
	class={triggerClass}
	searchable
	bind:value
	onValueChange={onchange}
/>
