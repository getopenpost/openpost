<!--
	Rail Transitions tab: about twelve curated transitions first, every
	transition by category behind "Show all", saved transitions on top. A click
	restyles the selected transition, or adds one at the selected clip or the nearest cut;
	dragging onto a cut adds it there.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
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
	import DefinitionMenuItems from './definitions/definition-menu-items.svelte';
	import DefinitionTools from './definitions/definition-tools.svelte';
	import { definitionIsReady } from '#lib/video-editor/definitions/runtime.ts';
	import { yourDefinitions } from '#lib/video-editor/definitions/project.ts';
	import { definitionStatus } from '#lib/video-editor/definitions/status.svelte.ts';
	import {
		definitionReference,
		isTransitionDefinition,
		type CustomDefinition
	} from '#lib/video-editor/definitions/types.ts';
	import { bringDefinitions, showDefinitions } from '#lib/video-editor/library/definitions.ts';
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
		custom?: CustomDefinition;
	}

	let tools = $state<DefinitionTools>();

	let query = $state('');
	let showAll = $state(false);
	let renaming = $state<LibraryEntry | null>(null);
	let renameOpen = $state(false);

	const catalog = transitionCatalog();
	const CATEGORIES = [
		{ id: 'basic', label: m.video_editor_transition_category_basic },
		{ id: 'dissolve', label: m.video_editor_transition_category_dissolve },
		{ id: 'motion', label: m.common_motion },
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

	const yours = $derived<GallerySection<TransitionItem>>({
		id: 'yours',
		label: m.video_editor_definition_yours(),
		items: yourDefinitions()
			.filter(isTransitionDefinition)
			.map((custom) => {
				const reference = definitionReference(custom);
				const reason = definitionStatus.reasonOf(reference);
				return {
					id: reference,
					label: custom.name,
					presentation: reference,
					custom,
					...(reason && { disabledReason: reason })
				};
			})
	});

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
				yours,
				saved,
				{
					id: 'curated',
					label: m.video_editor_transitions(),
					items: catalog.curated.map(toItem),
					hideHeading: saved.items.length + yours.items.length === 0,
					footer: catalog.all.length > catalog.curated.length
				}
			];
		return [
			yours,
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
		return m.video_editor_gallery_transition_nearest();
	}

	async function apply(item: TransitionItem): Promise<void> {
		const { entry } = item;
		if (entry?.recipe.kind === 'transition' && entry.recipe.definitions) {
			try {
				onapply((await bringDefinitions(entry.recipe)).presentation, item.direction);
			} catch (cause) {
				showToast(toUserMessage(cause, m.video_editor_library_failed()), 'error');
				return;
			}
		} else onapply(item.presentation, item.direction);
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

	$effect(() => void showDefinitions(savedEntries('transition').map(({ recipe }) => recipe)));

	onDestroy(clearTransitionDragData);
</script>

{#snippet thumb(item: TransitionItem, active: boolean)}
	{#if item.disabledReason}
		<span
			class="flex size-full items-center justify-center bg-[var(--video-editor-surface)] px-1.5 text-center text-[10px] leading-3 text-[var(--video-editor-danger,var(--video-editor-muted))]"
		>
			<span class="line-clamp-3">{item.disabledReason}</span>
		</span>
	{:else if definitionIsReady(item.presentation)}
		<TransitionThumbnail presentationId={item.presentation} direction={item.direction} {active} />
	{/if}
{/snippet}

{#snippet savedMenu(item: TransitionItem)}
	{#if item.entry}
		<SavedMenuItems entry={item.entry} onrename={startRename} />
	{:else if item.custom}
		<DefinitionMenuItems
			definition={item.custom}
			onedit={(custom) => tools?.edit(custom)}
			onduplicate={(custom) => tools?.duplicate(custom)}
		/>
	{/if}
{/snippet}

{#snippet before()}<DefinitionTools bind:this={tools} kind="transition" />{/snippet}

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
	onactivate={(item) => void apply(item)}
	ondragstart={startDrag}
	ondragend={clearTransitionDragData}
	menu={savedMenu}
	hasMenu={(item) => Boolean(item.entry || item.custom)}
	{before}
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
