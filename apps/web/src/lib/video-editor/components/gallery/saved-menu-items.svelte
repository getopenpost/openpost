<!-- Rename and Delete for a saved library item, rendered inside a gallery card menu. -->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import type { LibraryEntry } from '../../library/types';
	import { removeSavedEntry } from './saved-entries';

	let { entry, onrename }: { entry: LibraryEntry; onrename: (entry: LibraryEntry) => void } =
		$props();
</script>

<DropdownMenu.Item onclick={() => onrename(entry)}>{m.common_rename()}</DropdownMenu.Item>
<DropdownMenu.Item variant="destructive" onclick={() => void removeSavedEntry(entry)}
	>{m.common_delete()}</DropdownMenu.Item
>
