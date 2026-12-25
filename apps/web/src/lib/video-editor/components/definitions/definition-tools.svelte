<!-- Create and Import above a gallery, and the editor its "Yours" cards open. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		referencesInProject,
		updateClipsToNewest,
		type DefinitionDraft
	} from '#lib/video-editor/definitions/store.svelte.ts';
	import { projectDefinitions } from '#lib/video-editor/definitions/project.ts';
	import {
		definitionHasCode,
		definitionReference,
		type CustomDefinition
	} from '#lib/video-editor/definitions/types.ts';
	import type DefinitionEditor from './definition-editor.svelte';

	let { kind }: { kind: 'transition' | 'effect' } = $props();

	let Editor = $state.raw<typeof DefinitionEditor | null>(null);
	let open = $state(false);
	let loading = $state(false);
	let session = $state.raw<{ start?: DefinitionDraft; editing?: string }>({});
	/** Work closed without saving; the next Create continues it. */
	let unfinished: DefinitionDraft | undefined;
	let picker = $state<HTMLInputElement | null>(null);

	function draftOf(definition: CustomDefinition): DefinitionDraft {
		const { id: _id, version: _version, createdAt: _at, removed: _removed, ...draft } = definition;
		return draft;
	}

	async function show(next: typeof session): Promise<void> {
		loading = true;
		try {
			// The editor is large and rarely needed, so it loads on the first press.
			Editor ??= (await import('./definition-editor.svelte')).default;
			session = next;
			open = true;
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_definition_open_failed()), 'error');
		} finally {
			loading = false;
		}
	}

	export function edit(definition: CustomDefinition): void {
		void show({ start: draftOf(definition), editing: definition.id });
	}

	export function duplicate(definition: CustomDefinition): void {
		const name = m.image_editor_layer_copy_name({ name: definition.name });
		void show({ start: { ...draftOf(definition), name } });
	}

	function saved(definition: CustomDefinition): void {
		if (!session.editing) unfinished = undefined;
		const used = referencesInProject();
		const older = projectDefinitions().some(
			(entry) =>
				entry.id === definition.id &&
				entry.version < definition.version &&
				used.has(definitionReference(entry))
		);
		if (older)
			showToast(m.video_editor_definition_saved({ name: definition.name }), 'success', {
				actionLabel: m.video_editor_definition_update_clips(),
				onAction: () => void updateClipsToNewest(definition.id)
			});
	}

	async function importFile(file: File | undefined): Promise<void> {
		if (!file) return;
		try {
			const { importDefinitionFile } = await import('#lib/video-editor/definitions/file.ts');
			const result = await importDefinitionFile(file);
			if (!result.ok) {
				const [first] = result.problems;
				showToast(first?.message ?? m.video_editor_definition_file_unreadable(), 'error');
				return;
			}
			const names = result.definitions.map(({ name }) => name).join(', ');
			showToast(
				result.definitions.some(definitionHasCode)
					? m.video_editor_definition_imported_code({ name: names })
					: m.video_editor_definition_imported({ name: names }),
				'success'
			);
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_definition_file_unreadable()), 'error');
		}
	}
</script>

<div class="mb-1 flex gap-1">
	<Button
		type="button"
		size="sm"
		variant="outline"
		class="h-8 min-w-0 flex-1 text-xs [@media(pointer:coarse)]:min-h-11"
		disabled={loading}
		onclick={() => show({ start: unfinished })}
	>
		<ThemeIcon role="add" class="size-3.5" />
		{m.common_create()}
	</Button>
	<Button
		type="button"
		size="sm"
		variant="ghost"
		class="h-8 text-xs [@media(pointer:coarse)]:min-h-11"
		onclick={() => picker?.click()}
	>
		{m.video_editor_definition_import()}
	</Button>
	<Input
		bind:ref={picker}
		type="file"
		class="hidden"
		accept=".json,application/json"
		onchange={(event) => {
			void importFile(event.currentTarget.files?.[0]);
			event.currentTarget.value = '';
		}}
	/>
</div>
{#if Editor && open}
	<Editor
		bind:open
		{kind}
		start={session.start}
		editing={session.editing}
		onclosed={(draft) => {
			if (!session.editing) unfinished = draft;
		}}
		onsaved={saved}
	/>
{/if}
