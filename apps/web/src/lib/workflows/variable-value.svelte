<script lang="ts">
	import type { Snippet } from 'svelte';
	import { REFERENCE_TYPE, variableFields } from './variable-fields.svelte.ts';

	/** One value a step can use. Press it, or drag it onto the exact place in a setting. */
	let {
		reference,
		label,
		class: className = '',
		children
	}: {
		reference: string;
		/** What the chip under the pointer says while dragging. */
		label: string;
		class?: string;
		children: Snippet;
	} = $props();
	const fields = variableFields();

	function lift(event: DragEvent) {
		if (!fields || !event.dataTransfer) return;
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setData(REFERENCE_TYPE, reference);
		event.dataTransfer.setData('text/plain', `{{${reference}}}`);
		const chip = document.createElement('span');
		chip.textContent = label;
		chip.className =
			'fixed -top-96 start-0 max-w-64 truncate rounded-md border border-primary bg-card px-2 py-1 text-xs font-medium text-card-foreground';
		document.body.append(chip);
		event.dataTransfer.setDragImage(chip, 12, 14);
		// The browser has copied the chip by the next frame. A change to the page before then can cancel the drag.
		requestAnimationFrame(() => {
			chip.remove();
			fields.dragging = reference;
		});
	}
	function drop() {
		if (fields) requestAnimationFrame(() => (fields.dragging = ''));
	}
</script>

<!-- A div, because Firefox does not drag buttons. -->
<div
	role="button"
	tabindex="0"
	draggable="true"
	data-variable={reference}
	class="cursor-grab rounded-md hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring active:cursor-grabbing {fields?.dragging ===
	reference
		? 'opacity-50'
		: ''} {className}"
	ondragstart={lift}
	ondragend={drop}
	onclick={() => void fields?.press(reference)}
	onkeydown={(event) => {
		if ((event.key !== 'Enter' && event.key !== ' ') || event.metaKey || event.ctrlKey) return;
		event.preventDefault();
		void fields?.press(reference);
	}}
>
	{@render children()}
</div>
