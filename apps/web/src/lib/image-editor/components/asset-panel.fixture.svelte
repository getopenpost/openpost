<script lang="ts">
	import { untrack } from 'svelte';
	import { provideImageEditor, type ImageEditorController } from '../editor.svelte';
	import AssetPanel from './asset-panel.svelte';
	let {
		editor,
		guestMode,
		onfiles = () => undefined,
		ondone
	}: {
		editor: ImageEditorController;
		guestMode: boolean;
		onfiles?: (files: File[]) => void;
		ondone?: () => void;
	} = $props();
	provideImageEditor(untrack(() => editor));
</script>

<div class="bg-background text-foreground" style="height: 640px; width: 320px;">
	<AssetPanel {guestMode} {onfiles} {ondone} />
</div>
