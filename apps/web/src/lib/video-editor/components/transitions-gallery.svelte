<!--
	Rail Transitions tab: about twelve curated transitions first, every
	transition by category behind "Show all", saved transitions on top. A click
	restyles the selected transition or adds one at the selected clip's edge;
	dragging onto a cut adds it there.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
	import type { TransitionDirection } from '#lib/video-editor/project/types.ts';
	import { transitionCatalog } from '#lib/video-editor/transitions/catalog.ts';
	import type { TransitionDefinition } from '#lib/video-editor/transitions/types.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import type { LibraryEntry } from '#lib/video-editor/library/types.ts';
	import {
		clearTransitionDragData,
		setTransitionDragData,
		TRANSITION_DRAG_MIME,
		type TransitionDragData
	} from '#lib/video-editor/timeline/transition-drop.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import TransitionThumbnail from './transition-thumbnail.svelte';
	import Gallery from './gallery/gallery.svelte';
	import { applyToHint } from './gallery/gallery-hints';
	import type { GalleryItem, GallerySection } from './gallery/gallery-types';
	import RenameDialog from './gallery/rename-dialog.svelte';
	import { dragSavedEntry, renameSavedEntry, savedEntries } from './gallery/saved-entries';
	import SavedMenuItems from './gallery/saved-menu-items.svelte';

	let {
		onapply
	}: {
		onapply: (presentation: string, direction?: TransitionDirection) => void;
	} = $props();

	interface TransitionItem extends GalleryItem {
		presentation: string;
		direction?: TransitionDirection;
		entry?: LibraryEntry;
	}

	let query = $state('');
	let showAll = $state(false);
	let renaming = $state<LibraryEntry | null>(null);
	let renameOpen = $state(false);

	const catalog = transitionCatalog();
	const CATEGORIES = [
		{ id: 'basic', label: m.video_editor_transition_category_basic },
		{ id: 'dissolve', label: m.video_editor_transition_category_dissolve },
		{ id: 'motion', label: m.video_editor_transition_category_motion },
		{ id: 'wipe', label: m.video_editor_transition_category_wipe },
		{ id: 'iris', label: m.video_editor_transition_category_iris },
		{ id: 'shape', label: m.video_editor_transition_category_shape },
		{ id: 'custom', label: m.video_editor_transition_category_custom }
	];

	function toItem(definition: TransitionDefinition): TransitionItem {
		const direction: TransitionDirection | undefined = definition.directions?.[0];
		return {
			id: definition.id,
			label: definition.label,
			keywords: definition.category,
			presentation: definition.id,
			direction,
			favorite: {
				catalogId: `transition:${definition.id}`,
				recipe: { kind: 'transition', presentation: definition.id, direction }
			}
		};
	}

	const sections = $derived.by((): GallerySection<TransitionItem>[] => {
		const saved: GallerySection<TransitionItem> = {
			id: 'saved',
			label: m.video_editor_library_saved(),
			items: savedEntries('transition').flatMap((entry) =>
				entry.recipe.kind === 'transition'
					? [
							{
								id: `saved:${entry.id}`,
								label: entry.name,
								presentation: entry.recipe.presentation,
								direction: entry.recipe.direction,
								entry
							}
						]
					: []
			)
		};
		if (!showAll && query.trim() === '')
			return [
				saved,
				{
					id: 'curated',
					label: m.video_editor_transitions(),
					items: catalog.curated.map(toItem),
					hideHeading: saved.items.length === 0,
					footer: catalog.all.length > catalog.curated.length
				}
			];
		return [
			saved,
			...CATEGORIES.map((category) => ({
				id: category.id,
				label: category.label(),
				items: catalog.all.filter((definition) => definition.category === category.id).map(toItem)
			}))
		];
	});

	function hint(): string {
		if (editorSelection.transitionId) return m.video_editor_gallery_restyle_transition();
		const itemId = editorSelection.itemId;
		if (itemId && editorSelection.ids.length === 1 && timelineStore.itemById.has(itemId))
			return applyToHint([itemId]);
		return m.video_editor_gallery_transition_hint();
	}

	function apply(item: TransitionItem): void {
		onapply(item.presentation, item.direction);
		if (item.entry) void videoLibrary.update(item.entry, { lastUsed: Date.now() });
	}

	function startDrag(item: TransitionItem, event: DragEvent): void {
		if (!event.dataTransfer) return;
		if (item.entry) {
			dragSavedEntry(event, item.entry);
			return;
		}
		const payload: TransitionDragData = {
			presentation: item.presentation,
			label: item.label,
			direction: item.direction
		};
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setData(TRANSITION_DRAG_MIME, JSON.stringify(payload));
		setTransitionDragData(payload);
	}

	function startRename(entry: LibraryEntry): void {
		renaming = entry;
		renameOpen = true;
	}

	onDestroy(clearTransitionDragData);
</script>

{#snippet thumb(item: TransitionItem, active: boolean)}
	<TransitionThumbnail presentationId={item.presentation} direction={item.direction} {active} />
{/snippet}

{#snippet savedMenu(item: TransitionItem)}
	{#if item.entry}<SavedMenuItems entry={item.entry} onrename={startRename} />{/if}
{/snippet}

{#snippet showAllFooter(_section: string)}
	<Button size="sm" variant="ghost" class="h-7 w-full text-xs" onclick={() => (showAll = true)}>
		{m.video_editor_gallery_show_all_transitions({
			count: catalog.all.length - catalog.curated.length
		})}
	</Button>
{/snippet}

<Gallery
	label={m.video_editor_transitions()}
	{sections}
	bind:query
	chips={showAll}
	searchPlaceholder={m.video_editor_transition_search()}
	{thumb}
	{hint}
	onactivate={apply}
	ondragstart={startDrag}
	ondragend={clearTransitionDragData}
	menu={savedMenu}
	hasMenu={(item) => Boolean(item.entry)}
	sectionFooter={showAllFooter}
/>
{#if renaming}
	{@const entry = renaming}
	<RenameDialog
		bind:open={renameOpen}
		name={entry.name}
		onrename={(name) => renameSavedEntry(entry, name)}
	/>
{/if}
