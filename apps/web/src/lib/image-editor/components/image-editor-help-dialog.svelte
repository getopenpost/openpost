<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorCommandsForCategory, type ImageEditorCommandID } from '../commands';

	let {
		open = $bindable(),
		commandCategoryLabel,
		commandLabel,
		commandShortcut
	}: {
		open: boolean;
		commandCategoryLabel: (
			category: 'file' | 'edit' | 'layer' | 'select' | 'view' | 'tools'
		) => string;
		commandLabel: (id: ImageEditorCommandID) => string;
		commandShortcut: (id: ImageEditorCommandID) => string;
	} = $props();
	const shortcutHelpGroups = (['file', 'edit', 'layer', 'select', 'view', 'tools'] as const)
		.map((category) => ({
			category,
			commands: imageEditorCommandsForCategory(category).filter(
				(command) => command.shortcuts.length > 0
			)
		}))
		.filter((group) => group.commands.length > 0);
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>{m.image_editor_help_title()}</Dialog.Title>
		</Dialog.Header>
		<ul class="list-disc space-y-2 ps-5 text-sm">
			<li>{m.image_editor_help_add()}</li>
			<li>{m.image_editor_help_select()}</li>
			<li>{m.image_editor_help_export()}</li>
		</ul>
		<div class="rounded-lg bg-muted p-3 text-sm">
			<p class="font-medium">{m.common_keyboard_shortcuts()}</p>
			<div class="mt-2 grid max-h-72 gap-3 overflow-y-auto">
				{#each shortcutHelpGroups as group (group.category)}
					<section>
						<h3 class="text-xs font-medium">{commandCategoryLabel(group.category)}</h3>
						<dl class="mt-1 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
							{#each group.commands as command (command.id)}
								<dt class="text-muted-foreground">{commandLabel(command.id)}</dt>
								<dd class="text-end font-mono text-xs" dir="ltr">{commandShortcut(command.id)}</dd>
							{/each}
						</dl>
					</section>
				{/each}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
