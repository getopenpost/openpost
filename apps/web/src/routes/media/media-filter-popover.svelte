<!--
	The less common Media filters, next to the button that opens them. Each choice
	applies at once; a range applies only while it makes sense.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import * as Popover from '@openpost/ui/components/popover';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Switch } from '@openpost/ui/components/switch';
	import AppSelect from '#lib/components/app-select.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { defaultAdvancedFilters, type MediaAdvancedFilters } from './media-library.svelte';

	type Ranges = Pick<
		MediaAdvancedFilters,
		'minWidth' | 'minHeight' | 'maxWidth' | 'maxHeight' | 'dateFrom' | 'dateTo'
	>;
	type Filters = MediaAdvancedFilters & { favoritesOnly: boolean };

	let {
		value,
		count = 0,
		showFavorites = true,
		class: className = '',
		onChange
	}: {
		value: Filters;
		/** How many filters in here are on. */
		count?: number;
		showFavorites?: boolean;
		class?: string;
		onChange: (patch: Partial<Filters>) => void;
	} = $props();

	const fieldId = $props.id();
	let open = $state(false);
	let ranges = $state<Ranges>(untrack(currentRanges));
	const widthInvalid = $derived(ranges.maxWidth > 0 && ranges.minWidth > ranges.maxWidth);
	const heightInvalid = $derived(ranges.maxHeight > 0 && ranges.minHeight > ranges.maxHeight);
	const dateInvalid = $derived(
		Boolean(ranges.dateFrom && ranges.dateTo && ranges.dateFrom > ranges.dateTo)
	);

	function currentRanges(): Ranges {
		const { minWidth, minHeight, maxWidth, maxHeight, dateFrom, dateTo } = value;
		return { minWidth, minHeight, maxWidth, maxHeight, dateFrom, dateTo };
	}

	function setOpen(next: boolean): void {
		if (next) ranges = currentRanges();
		open = next;
	}

	function applyRanges(): void {
		if (widthInvalid || heightInvalid || dateInvalid) return;
		onChange({
			...ranges,
			minWidth: ranges.minWidth || 0,
			minHeight: ranges.minHeight || 0,
			maxWidth: ranges.maxWidth || 0,
			maxHeight: ranges.maxHeight || 0
		});
	}

	function reset(): void {
		const { mediaType: _type, ...defaults } = defaultAdvancedFilters();
		onChange({ ...defaults, favoritesOnly: false });
		const { minWidth, minHeight, maxWidth, maxHeight, dateFrom, dateTo } = defaults;
		ranges = { minWidth, minHeight, maxWidth, maxHeight, dateFrom, dateTo };
	}
</script>

{#snippet number(key: 'minWidth' | 'minHeight' | 'maxWidth' | 'maxHeight', label: string)}
	{@const invalid = key.endsWith('Width') ? widthInvalid : heightInvalid}
	<label class="grid min-w-0 gap-1 text-xs font-medium">
		<span>{label}</span>
		<Input
			class="min-w-0 px-2"
			type="number"
			min="0"
			bind:value={ranges[key]}
			onchange={applyRanges}
			aria-invalid={invalid}
			aria-describedby={invalid ? `${fieldId}-dimensions-error` : undefined}
		/>
	</label>
{/snippet}

{#snippet date(key: 'dateFrom' | 'dateTo', label: string)}
	<label class="grid min-w-0 gap-1 text-xs font-medium">
		<span>{label}</span>
		<Input
			class="min-w-0 px-2"
			type="date"
			bind:value={ranges[key]}
			onchange={applyRanges}
			aria-invalid={dateInvalid}
			aria-describedby={dateInvalid ? `${fieldId}-date-error` : undefined}
		/>
	</label>
{/snippet}

<Popover.Root bind:open={() => open, setOpen}>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline" class={className}>
				<ThemeIcon role="filter" class="size-4" />
				<span class="max-sm:sr-only">{m.common_filters()}</span>
				{#if count > 0}
					<span class="text-xs font-semibold text-primary tabular-nums">{count}</span>
				{/if}
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="end"
		class="max-h-(--bits-popover-content-available-height) w-80 max-w-[calc(100vw-1rem)] space-y-3 overflow-y-auto"
	>
		{#if showFavorites}
			<label class="flex items-center justify-between gap-3 text-sm font-medium">
				{m.media_favorites_only()}
				<Switch
					checked={value.favoritesOnly}
					onCheckedChange={(favoritesOnly) =>
						onChange(favoritesOnly ? { favoritesOnly, usage: 'all' } : { favoritesOnly })}
				/>
			</label>
		{/if}
		<label class="flex items-center justify-between gap-3 text-sm font-medium">
			{m.media_filter_unused()}
			<Switch
				checked={value.usage === 'unused'}
				onCheckedChange={(unused) =>
					onChange(unused ? { usage: 'unused', favoritesOnly: false } : { usage: 'all' })}
			/>
		</label>
		<div class="grid grid-cols-2 gap-2">
			<label class="grid min-w-0 gap-1 text-xs font-medium">
				<span>{m.media_source()}</span>
				<AppSelect
					value={value.source}
					onValueChange={(source) => onChange({ source })}
					ariaLabel={m.media_source()}
					options={[
						{ value: 'all', label: m.common_all() },
						{ value: 'upload', label: m.media_uploads() },
						{ value: 'media_copy', label: m.media_copies() },
						{ value: 'camera', label: m.common_camera() },
						{ value: 'screenshot_template', label: m.common_templates() },
						{ value: 'image_editor_export', label: m.media_image_editor_exports() },
						{ value: 'image_editor_edit', label: m.media_image_editor_edits() },
						{ value: 'background_removal', label: m.media_background_removal() }
					]}
				/>
			</label>
			<label class="grid min-w-0 gap-1 text-xs font-medium">
				<span>{m.common_aspect_ratio()}</span>
				<AppSelect
					value={value.aspect}
					onValueChange={(aspect) => onChange({ aspect })}
					ariaLabel={m.common_aspect_ratio()}
					options={[
						{ value: 'all', label: m.common_all() },
						{ value: 'square', label: m.media_square() },
						{ value: 'portrait', label: m.common_portrait() },
						{ value: 'landscape', label: m.common_landscape() }
					]}
				/>
			</label>
		</div>
		<Disclosure summary={m.media_dimensions_date()}>
			<div class="grid grid-cols-2 gap-2 pt-1">
				{@render date('dateFrom', m.common_from())}
				{@render date('dateTo', m.media_to())}
				{@render number('minWidth', m.media_min_width())}
				{@render number('minHeight', m.media_min_height())}
				{@render number('maxWidth', m.media_max_width())}
				{@render number('maxHeight', m.media_max_height())}
			</div>
		</Disclosure>
		{#if widthInvalid || heightInvalid}
			<p id={`${fieldId}-dimensions-error`} role="alert" class="text-xs text-destructive">
				{m.media_dimensions_range_invalid()}
			</p>
		{/if}
		{#if dateInvalid}
			<p id={`${fieldId}-date-error`} role="alert" class="text-xs text-destructive">
				{m.media_date_range_invalid()}
			</p>
		{/if}
		{#if count > 0}
			<Button variant="ghost" size="sm" class="w-full" onclick={reset}>
				{m.common_clear_filters()}
			</Button>
		{/if}
	</Popover.Content>
</Popover.Root>
