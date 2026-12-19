<!--
	More filters for the Media Library: usage, type, source, shape, size and date.
	Edits a draft and applies it on Apply. Mount it only while open so each
	opening starts from the current filters.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { defaultAdvancedFilters, type MediaAdvancedFilters } from './media-library.svelte';

	interface Props {
		open?: boolean;
		value: MediaAdvancedFilters;
		onApply: (filters: MediaAdvancedFilters) => void;
	}

	let { open = $bindable(false), value, onApply }: Props = $props();
	// The page passes its full discovery state. Only apply fields edited here.
	const draft = $state<MediaAdvancedFilters>(
		untrack(() => ({
			usage: value.usage,
			mediaType: value.mediaType,
			source: value.source,
			aspect: value.aspect,
			minWidth: value.minWidth,
			minHeight: value.minHeight,
			maxWidth: value.maxWidth,
			maxHeight: value.maxHeight,
			dateFrom: value.dateFrom,
			dateTo: value.dateTo
		}))
	);
	const fieldId = $props.id();
	const widthInvalid = $derived(draft.maxWidth > 0 && draft.minWidth > draft.maxWidth);
	const heightInvalid = $derived(draft.maxHeight > 0 && draft.minHeight > draft.maxHeight);
	const dateInvalid = $derived(
		Boolean(draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo)
	);
	const rangesInvalid = $derived(widthInvalid || heightInvalid || dateInvalid);

	function reset(): void {
		Object.assign(draft, defaultAdvancedFilters());
	}

	function apply(): void {
		if (rangesInvalid) return;
		onApply({ ...draft });
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-h-[calc(100dvh-1rem)] overflow-y-auto sm:max-w-xl">
		<Dialog.Header>
			<Dialog.Title>{m.media_more_filters()}</Dialog.Title>
		</Dialog.Header>
		<div class="grid gap-4 py-2 sm:grid-cols-2">
			<label class="grid gap-1.5 text-sm font-medium">
				<span>{m.media_filter_usage()}</span>
				<AppSelect
					bind:value={draft.usage}
					ariaLabel={m.media_filter_usage()}
					options={[
						{ value: 'all', label: m.common_all() },
						{ value: 'unused', label: m.media_filter_unused() }
					]}
					class="h-11 w-full"
				/>
			</label>
			<label class="grid gap-1.5 text-sm font-medium">
				<span>{m.media_type()}</span>
				<AppSelect
					bind:value={draft.mediaType}
					ariaLabel={m.media_type()}
					options={[
						{ value: 'all', label: m.common_all() },
						{ value: 'image', label: m.common_images() },
						{ value: 'video', label: m.common_videos() },
						{ value: 'audio', label: m.common_audio() }
					]}
					class="h-11 w-full"
				/>
			</label>
			<label class="grid gap-1.5 text-sm font-medium">
				<span>{m.media_source()}</span>
				<AppSelect
					bind:value={draft.source}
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
					class="h-11 w-full"
				/>
			</label>
			<label class="grid gap-1.5 text-sm font-medium">
				<span>{m.common_aspect_ratio()}</span>
				<AppSelect
					bind:value={draft.aspect}
					ariaLabel={m.common_aspect_ratio()}
					options={[
						{ value: 'all', label: m.common_all() },
						{ value: 'square', label: m.media_square() },
						{ value: 'portrait', label: m.common_portrait() },
						{ value: 'landscape', label: m.common_landscape() }
					]}
					class="h-11 w-full"
				/>
			</label>
		</div>
		<Disclosure summary={m.media_dimensions_date()} class="border-y py-1">
			<div class="grid gap-3 pb-3 sm:grid-cols-2">
				<div class="grid grid-cols-2 gap-2">
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.media_min_width()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="number"
							min="0"
							bind:value={draft.minWidth}
							aria-invalid={widthInvalid}
							aria-describedby={widthInvalid ? `${fieldId}-dimensions-error` : undefined}
						/>
					</label>
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.media_min_height()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="number"
							min="0"
							bind:value={draft.minHeight}
							aria-invalid={heightInvalid}
							aria-describedby={heightInvalid ? `${fieldId}-dimensions-error` : undefined}
						/>
					</label>
				</div>
				<div class="grid grid-cols-2 gap-2">
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.media_max_width()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="number"
							min="0"
							bind:value={draft.maxWidth}
							aria-invalid={widthInvalid}
							aria-describedby={widthInvalid ? `${fieldId}-dimensions-error` : undefined}
						/>
					</label>
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.media_max_height()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="number"
							min="0"
							bind:value={draft.maxHeight}
							aria-invalid={heightInvalid}
							aria-describedby={heightInvalid ? `${fieldId}-dimensions-error` : undefined}
						/>
					</label>
				</div>
				<div class="grid grid-cols-2 gap-2 sm:col-span-2">
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.common_from()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="date"
							bind:value={draft.dateFrom}
							aria-invalid={dateInvalid}
							aria-describedby={dateInvalid ? `${fieldId}-date-error` : undefined}
						/>
					</label>
					<label class="grid gap-1 text-xs font-medium">
						<span>{m.media_to()}</span>
						<Input
							class="h-11 min-w-0 px-2"
							type="date"
							bind:value={draft.dateTo}
							aria-invalid={dateInvalid}
							aria-describedby={dateInvalid ? `${fieldId}-date-error` : undefined}
						/>
					</label>
				</div>
			</div>
		</Disclosure>
		{#if widthInvalid || heightInvalid}
			<p id={`${fieldId}-dimensions-error`} role="alert" class="text-sm text-destructive">
				{m.media_dimensions_range_invalid()}
			</p>
		{/if}
		{#if dateInvalid}
			<p id={`${fieldId}-date-error`} role="alert" class="text-sm text-destructive">
				{m.media_date_range_invalid()}
			</p>
		{/if}
		<Dialog.Footer>
			<Button variant="ghost" onclick={reset}>{m.common_reset()}</Button>
			<Button disabled={rangesInvalid} onclick={apply}>{m.common_apply_filters()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
