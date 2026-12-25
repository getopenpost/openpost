<!-- What can be done with one of the project's own transitions or effects. -->
<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { definitionFile, portableDefinition } from '#lib/video-editor/definitions/file.ts';
	import {
		removeDefinition,
		restoreDefinition
	} from '#lib/video-editor/definitions/store.svelte.ts';
	import {
		definitionReference,
		isTransitionDefinition,
		type CustomDefinition
	} from '#lib/video-editor/definitions/types.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';

	let {
		definition,
		onedit,
		onduplicate
	}: {
		definition: CustomDefinition;
		onedit: (definition: CustomDefinition) => void;
		onduplicate: (definition: CustomDefinition) => void;
	} = $props();

	async function saveToLibrary(): Promise<void> {
		const reference = definitionReference(definition);
		const definitions = [portableDefinition(definition)];
		try {
			await videoLibrary.save(
				definition.name,
				isTransitionDefinition(definition)
					? { kind: 'transition', presentation: reference, definitions }
					: { kind: 'effects', effects: [{ kind: 'gpu', effectId: reference }], definitions },
				'',
				false
			);
			showToast(m.video_editor_definition_saved({ name: definition.name }), 'success');
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_library_failed()), 'error');
		}
	}

	function download(): void {
		const file = definitionFile(definition);
		downloadBlob(file, file.name);
	}

	function remove(): void {
		if (!removeDefinition(definition.id)) return;
		showToast(m.video_editor_library_remove({ name: definition.name }), 'neutral', {
			actionLabel: m.common_undo(),
			onAction: () => restoreDefinition(definition.id)
		});
	}
</script>

<DropdownMenu.Item onclick={() => onedit(definition)}>{m.common_edit()}</DropdownMenu.Item>
<DropdownMenu.Item onclick={() => onduplicate(definition)}>
	{m.common_duplicate()}
</DropdownMenu.Item>
<DropdownMenu.Item onclick={() => void saveToLibrary()}>
	{m.video_editor_definition_save_to_library()}
</DropdownMenu.Item>
<DropdownMenu.Item onclick={download}>{m.common_export()}</DropdownMenu.Item>
<DropdownMenu.Item variant="destructive" onclick={remove}>{m.common_delete()}</DropdownMenu.Item>
