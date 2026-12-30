<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import MediaPicker from './media-picker.svelte';

	let props: Omit<ComponentProps<typeof MediaPicker>, 'open' | 'workspaceId'> = $props();
	let owner = $state.raw({ workspace_id: 'ws-1' });

	/** Saving answers with a new copy of the document in the same workspace. */
	export function save() {
		owner = { ...owner };
	}
</script>

<MediaPicker {...props} open workspaceId={owner.workspace_id} />
