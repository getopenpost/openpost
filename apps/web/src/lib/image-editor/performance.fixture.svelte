<script lang="ts">
	import { untrack } from 'svelte';
	import ImageColorWorkspace from './components/image-color-workspace.svelte';
	import ImageEditorCanvas from './components/image-editor-canvas.svelte';
	import { provideImageEditor, type ImageEditorController } from './editor.svelte';

	let {
		editor,
		mode = 'color'
	}: {
		editor: ImageEditorController;
		mode?: 'color' | 'canvas';
	} = $props();
	provideImageEditor(untrack(() => editor));
</script>

<div style="width: 640px; height: 480px; position: relative;">
	{#if mode === 'color'}
		<ImageColorWorkspace />
	{:else}
		<ImageEditorCanvas />
	{/if}
</div>
