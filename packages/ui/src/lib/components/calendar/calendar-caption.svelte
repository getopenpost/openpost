<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import type Calendar from './calendar.svelte';
	import { Calendar as CalendarPrimitive } from 'bits-ui';
	import Field from '../select/select-field.svelte';
	import { DateFormatter, getLocalTimeZone, type DateValue } from '@internationalized/date';

	let {
		captionLayout,
		months,
		monthFormat,
		years,
		yearFormat,
		month,
		locale,
		placeholder = $bindable(),
		monthIndex = 0
	}: {
		captionLayout: ComponentProps<typeof Calendar>['captionLayout'];
		months: CalendarPrimitive.MonthSelectProps['months'];
		monthFormat: CalendarPrimitive.MonthSelectProps['monthFormat'];
		years: CalendarPrimitive.YearSelectProps['years'];
		yearFormat: CalendarPrimitive.YearSelectProps['yearFormat'];
		month: DateValue;
		placeholder: DateValue | undefined;
		locale: string;
		monthIndex: number;
	} = $props();

	function formatYear(date: DateValue) {
		const dateObj = date.toDate(getLocalTimeZone());
		if (typeof yearFormat === 'function') return yearFormat(dateObj.getFullYear());
		return new DateFormatter(locale, { year: yearFormat }).format(dateObj);
	}

	function formatMonth(date: DateValue) {
		const dateObj = date.toDate(getLocalTimeZone());
		if (typeof monthFormat === 'function') return monthFormat(dateObj.getMonth() + 1);
		return new DateFormatter(locale, { month: monthFormat }).format(dateObj);
	}

	const fields = $derived(new Intl.DisplayNames(locale, { type: 'dateTimeField' }));
	function change(unit: 'month' | 'year', value: string) {
		placeholder = month.set({ [unit]: Number(value) }).subtract({ months: monthIndex });
	}
</script>

{#snippet MonthSelect()}
	<CalendarPrimitive.MonthSelect {months} {monthFormat}>
		{#snippet child({ props, monthItems })}
			<Field
				size="sm"
				class="w-auto"
				ariaLabel={fields.of('month')}
				disabled={!!props.disabled}
				value={String(month.month)}
				onValueChange={(value) => change('month', value)}
				options={monthItems.map((item) => ({ value: String(item.value), label: item.label }))}
			/>
		{/snippet}
	</CalendarPrimitive.MonthSelect>
{/snippet}

{#snippet YearSelect()}
	<CalendarPrimitive.YearSelect {years} {yearFormat}>
		{#snippet child({ props, yearItems })}
			<Field
				size="sm"
				class="w-auto"
				ariaLabel={fields.of('year')}
				disabled={!!props.disabled}
				value={String(month.year)}
				onValueChange={(value) => change('year', value)}
				options={yearItems.map((item) => ({ value: String(item.value), label: item.label }))}
			/>
		{/snippet}
	</CalendarPrimitive.YearSelect>
{/snippet}

{#if captionLayout === 'dropdown'}
	{@render MonthSelect()}
	{@render YearSelect()}
{:else if captionLayout === 'dropdown-months'}
	{@render MonthSelect()}
	{#if placeholder}
		{formatYear(placeholder)}
	{/if}
{:else if captionLayout === 'dropdown-years'}
	{#if placeholder}
		{formatMonth(placeholder)}
	{/if}
	{@render YearSelect()}
{:else}
	{formatMonth(month)} {formatYear(month)}
{/if}
