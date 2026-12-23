<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Label } from '@openpost/ui/components/label';
	import FieldFeedback from '#lib/components/field-feedback.svelte';

	/**
	 * One setting: its name on the left and a short control at the end of the row.
	 * They stack when the page is narrow. Use SettingSwitch for on or off.
	 */
	interface Props {
		/** Id of the control the name belongs to. Omit for a group, a value or a button. */
		for?: string;
		/** Id for the name, when the control points at it with aria-labelledby. */
		labelId?: string;
		id?: string;
		label: string;
		/** Only when it changes the choice. */
		description?: string;
		error?: string;
		/** Keep a small control beside the name on phones too. */
		inline?: boolean;
		children: Snippet;
	}

	let {
		for: controlId,
		labelId,
		id,
		label,
		description,
		error = '',
		inline = false,
		children
	}: Props = $props();

	const descriptionId = $derived(controlId ? `${controlId}-description` : undefined);
</script>

<div
	{id}
	data-slot="setting-row"
	class={[
		'grid min-h-14 items-center gap-x-6 gap-y-2 py-3',
		inline
			? 'grid-cols-[minmax(0,1fr)_auto]'
			: 'grid-cols-[minmax(0,1fr)] @lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]'
	]}
>
	<div class="min-w-0">
		{#if controlId}
			<Label for={controlId} id={labelId} class="text-sm leading-5">{label}</Label>
		{:else}
			<p id={labelId} class="text-sm leading-5 font-medium">{label}</p>
		{/if}
		{#if description}
			<p id={descriptionId} class="mt-0.5 text-sm text-pretty text-muted-foreground">
				{description}
			</p>
		{/if}
	</div>
	<div class="min-w-0">
		{@render children()}
		{#if error}
			<FieldFeedback id={controlId ? `${controlId}-error` : ''} {error} touched />
		{/if}
	</div>
</div>
