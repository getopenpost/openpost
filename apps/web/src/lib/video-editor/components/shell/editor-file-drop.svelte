<!--
	Files dragged in from the computer join the project wherever they land. On an
	empty timeline they are placed too. Without this, the browser would leave the
	editor to open the file.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import FileDropOverlay from '#lib/components/file-drop-overlay.svelte';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';

	const shell = getEditorShell();
	let dragging = $state(false);
	/** A card or picture dragged inside the editor also carries "Files" in some browsers. */
	let internalDrag = false;
	let expiry: ReturnType<typeof setTimeout> | undefined;

	function end(): void {
		clearTimeout(expiry);
		dragging = false;
	}
	onDestroy(end);

	const holdsFiles = (event: DragEvent) =>
		!internalDrag &&
		!event.defaultPrevented &&
		Boolean(event.dataTransfer?.types.includes('Files'));
	const takesFiles = () =>
		!shell.layout.quickTrim && !document.querySelector('[role="dialog"], [role="alertdialog"]');

	function over(event: DragEvent): void {
		if (!holdsFiles(event)) return;
		event.preventDefault();
		const accepted = takesFiles();
		if (event.dataTransfer) event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
		dragging = accepted;
		// A cancelled native drag can stop sending dragover without a final dragleave.
		clearTimeout(expiry);
		expiry = setTimeout(end, 1000);
	}

	function drop(event: DragEvent): void {
		if (!holdsFiles(event)) return;
		event.preventDefault();
		end();
		if (!takesFiles()) return;
		void shell.imports.importFiles([...(event.dataTransfer?.files ?? [])], {
			place: timelineStore.items.length === 0
		});
	}
</script>

<svelte:window
	ondragstart={() => (internalDrag = true)}
	ondragend={() => (internalDrag = false)}
	ondragover={over}
	ondrop={(event) => {
		drop(event);
		internalDrag = false;
	}}
/>

{#if dragging}<FileDropOverlay label={m.video_editor_drop_files()} />{/if}
