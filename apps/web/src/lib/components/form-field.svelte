<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Label } from '@openpost/ui/components/label';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import { m } from '#lib/paraglide/messages.js';

	export interface FormFieldSlotArgs {
		id: string;
		describedBy: string | undefined;
		invalid: true | undefined;
	}

	interface Props {
		id: string;
		label: string;
		error?: string;
		touched?: boolean;
		required?: boolean;
		description?: string;
		/** Keeps the label for assistive technology when the dialog title already asks the question. */
		hideLabel?: boolean;
		class?: string;
		children: Snippet<[FormFieldSlotArgs]>;
	}

	let {
		id,
		label,
		error = '',
		touched = false,
		required = false,
		description,
		hideLabel = false,
		class: className = '',
		children
	}: Props = $props();

	const errorVisible = $derived(Boolean(touched && error));
	const feedbackId = $derived(`${id}-error`);
	const descriptionId = $derived(description ? `${id}-description` : undefined);
	const describedBy = $derived(
		[descriptionId, errorVisible ? feedbackId : undefined].filter(Boolean).join(' ') || undefined
	);
	const invalid = $derived<true | undefined>(errorVisible ? true : undefined);
</script>

<div class="space-y-2 {className}">
	<Label for={id} class={hideLabel ? 'sr-only' : undefined}>
		{label}{#if required}
			<span class="text-destructive" aria-hidden="true">*</span><span class="sr-only">
				{m.common_this_field_is_required()}</span
			>
		{/if}
	</Label>
	{@render children({ id, describedBy, invalid })}
	{#if description}
		<p id={descriptionId} class="text-xs leading-5 text-muted-foreground">{description}</p>
	{/if}
	<FieldFeedback id={feedbackId} {error} {touched} />
</div>
