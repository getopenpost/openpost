<script lang="ts">
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { m } from '#lib/paraglide/messages.js';
	import { useImageEditor } from '../editor.svelte';

	/** One page menu for right-click on a page and the "…" above the pages. */
	let {
		kind,
		pageID,
		onmove,
		onrename,
		onresize
	}: {
		kind: 'context' | 'dropdown';
		pageID: string;
		onmove: (delta: -1 | 1) => void;
		onrename: () => void;
		onresize: () => void;
	} = $props();

	const Menu = $derived<typeof ContextMenu | typeof DropdownMenu>(
		kind === 'dropdown' ? DropdownMenu : ContextMenu
	);
	const editor = useImageEditor();
	const pages = $derived(editor.document?.pages ?? []);
	const index = $derived(pages.findIndex((page) => page.id === pageID));
	const only = $derived(pages.length <= 1);
</script>

<Menu.Item disabled={!editor.canEdit} onSelect={() => editor.duplicatePage()}
	>{m.image_editor_duplicate_page()}</Menu.Item
>
<Menu.Item disabled={!editor.canEdit} onSelect={onrename}>{m.image_editor_rename_page()}</Menu.Item>
<Menu.Item disabled={!editor.canEdit} onSelect={onresize}>{m.image_editor_resize_page()}</Menu.Item>
<Menu.Item
	disabled={!editor.canEdit || only}
	reason={only ? m.image_editor_command_requires_pages() : undefined}
	onSelect={() => editor.stylePagesLike(pageID)}>{m.image_editor_style_pages()}</Menu.Item
>
<Menu.Separator />
<Menu.Item disabled={!editor.canEdit || index <= 0} onSelect={() => onmove(-1)}
	>{m.interaction_reorder_previous()}</Menu.Item
>
<Menu.Item disabled={!editor.canEdit || index >= pages.length - 1} onSelect={() => onmove(1)}
	>{m.interaction_reorder_next()}</Menu.Item
>
<Menu.Separator />
<Menu.Item
	variant="destructive"
	disabled={!editor.canEdit || only}
	onSelect={() => editor.deletePage()}>{m.image_editor_delete_page()}</Menu.Item
>
