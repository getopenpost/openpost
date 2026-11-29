<script lang="ts">
	import { untrack } from 'svelte';
	import { provideImageEditor, type ImageEditorController } from '../editor.svelte';
	import AssetPanel from './asset-panel.svelte';
	let { editor, guestMode }: { editor: ImageEditorController; guestMode: boolean } = $props();
	provideImageEditor(untrack(() => editor));
</script>

<div class="bg-background text-foreground" style="height: 640px; width: 320px;">
	<AssetPanel {guestMode} />
</div>
