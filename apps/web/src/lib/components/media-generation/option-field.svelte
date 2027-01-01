<!-- One setting of a mode, drawn from what the provider says it takes. -->
<script lang="ts">
	import type { MediaGenerationOption } from '@openpost/query-catalog';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { Switch } from '@openpost/ui/components/switch';
	import AppSelect from '#lib/components/app-select.svelte';
	import {
		fieldLabel,
		optionValueSchema,
		parseChoice,
		type OptionValue
	} from '#lib/media-generation/form.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		option,
		value,
		compact = false,
		onchange
	}: {
		option: MediaGenerationOption;
		value: OptionValue | undefined;
		compact?: boolean;
		onchange: (value: OptionValue | undefined) => void;
	} = $props();

	const id = $props.id();
	const label = $derived(fieldLabel(option.name));
	const size = $derived(compact ? 'xs' : 'default');
	const current = $derived(value ?? optionValueSchema.safeParse(option.default).data);
	const numeric = $derived(option.type === 'integer' || option.type === 'number');
	const range = $derived(
		option.min !== undefined && option.max !== undefined && option.max - option.min < 1000
			? `${option.min}–${option.max}`
			: ''
	);
	const choices = $derived([
		...(option.default === undefined && !option.required
			? [{ value: '', label: m.image_ai_automatic() }]
			: []),
		...(option.values ?? []).map((choice) => ({
			value: String(choice),
			label: fieldLabel(String(choice))
		}))
	]);

	function read(text: string) {
		if (text === '') return onchange(undefined);
		if (!numeric) return onchange(text);
		const number = Number(text);
		if (Number.isFinite(number)) onchange(number);
	}
</script>

{#if option.type === 'boolean'}
	<div class="flex min-h-9 items-center justify-between gap-3 self-end">
		<Label for={id} class={compact ? 'text-xs' : 'text-sm'}>{label}</Label>
		<Switch {id} checked={current === true} onCheckedChange={(checked) => onchange(checked)} />
	</div>
{:else}
	<div class="min-w-0 space-y-1.5">
		<Label for={id} class={compact ? 'text-xs' : 'text-sm'}>
			{label}
			{#if numeric && range}<span class="text-xs font-normal text-muted-foreground">{range}</span
				>{/if}
		</Label>
		{#if option.values?.length}
			<AppSelect
				{id}
				{size}
				value={current === undefined ? '' : String(current)}
				ariaLabel={label}
				placeholder={m.generation_choose()}
				options={choices}
				onValueChange={(text) => onchange(text === '' ? undefined : parseChoice(option, text))}
			/>
		{:else}
			<Input
				{id}
				{size}
				type={numeric ? 'number' : 'text'}
				inputmode={option.type === 'integer' ? 'numeric' : undefined}
				min={option.min}
				max={option.max}
				step={option.type === 'integer' ? 1 : 'any'}
				value={current ?? ''}
				placeholder={m.image_ai_automatic()}
				oninput={(event) => read(event.currentTarget.value)}
			/>
		{/if}
	</div>
{/if}
