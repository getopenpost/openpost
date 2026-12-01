<!--
	Rail Effects tab: the one effect catalogue (the inspector's add-effect
	picker reads the same module), saved effect stacks on top and novelty
	effects behind "Show all". A click applies to compatible selected clips,
	otherwise it adds an adjustment layer at the playhead.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { effectCatalog } from '#lib/video-editor/effects/catalog.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import type { LibraryEntry } from '#lib/video-editor/library/types.ts';
	import {
		addAdjustmentLayerWithEffects,
		addEffectTemplates
	} from '#lib/video-editor/timeline/actions/effects.ts';
	import {
		canApplyDroppedEffectsToItem,
		clearEffectDragData,
		setEffectDragData,
		type EffectDragData,
		type EffectTemplate
	} from '#lib/video-editor/timeline/effect-drop.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
	import EffectThumbnail from './effect-thumbnail.svelte';
	import Gallery from './gallery/gallery.svelte';
	import { addAtPlayheadHint, applyOrAddHint } from './gallery/gallery-hints';
	import type { GalleryItem, GallerySection } from './gallery/gallery-types';
	import RenameDialog from './gallery/rename-dialog.svelte';
	import { dragSavedEntry, renameSavedEntry, savedEntries } from './gallery/saved-entries';
	import SavedMenuItems from './gallery/saved-menu-items.svelte';

	let {
		selectedItemIds = [],
		oninserted,
		onedit
	}: {
		selectedItemIds?: string[];
		oninserted: (itemId: string) => void;
		onedit: () => void;
	} = $props();

	interface EffectItem extends GalleryItem {
		effects: EffectTemplate[];
		effectId?: string;
		entry?: LibraryEntry;
	}

	let query = $state('');
	let showAll = $state(false);
	let renaming = $state<LibraryEntry | null>(null);
	let renameOpen = $state(false);

	const catalog = effectCatalog();
	const extraCount = catalog.reduce(
		(count, group) => count + group.items.filter((item) => item.extra).length,
		0
	);
	const sections = $derived.by((): GallerySection<EffectItem>[] => {
		const includeExtra = showAll || query.trim() !== '';
		const saved = savedEntries('effects').map(
			(entry): EffectItem => ({
				id: `saved:${entry.id}`,
				label: entry.name,
				effects: entry.recipe.kind === 'effects' ? entry.recipe.effects : [],
				entry
			})
		);
		const groups = catalog.map((group) => ({
			id: group.id,
			label: group.label,
			items: group.items
				.filter((item) => includeExtra || !item.extra)
				.map(
					(item): EffectItem => ({
						id: item.id,
						label: item.label,
						effects: item.effects,
						effectId: item.effectId,
						favorite: {
							catalogId: `effects:${item.id}`,
							recipe: { kind: 'effects', effects: structuredClone(item.effects) }
						}
					})
				)
		}));
		const last = groups.findLastIndex((group) => group.items.length > 0);
		return [
			{ id: 'saved', label: m.video_editor_library_saved(), items: saved },
			...groups.map((group, index) => ({
				...group,
				footer: index === last && !showAll && extraCount > 0 && query.trim() === ''
			}))
		];
	});

	function compatibleSelection(): string[] {
		return [...new Set(selectedItemIds)].filter((id) => {
			const item = timelineStore.itemById.get(id);
			return item
				? canApplyDroppedEffectsToItem(item) &&
						!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
				: false;
		});
	}

	function cloneEffects(effects: readonly EffectTemplate[]): EffectTemplate[] {
		return effects.map((effect) => ({
			...effect,
			params: effect.params ? { ...effect.params } : undefined
		}));
	}

	function createAdjustment(label: string, effects: readonly EffectTemplate[] = []): void {
		oninserted(addAdjustmentLayerWithEffects(label, cloneEffects(effects)));
		onedit();
	}

	function apply(item: EffectItem): void {
		const targets = compatibleSelection();
		if (targets.length > 0 && addEffectTemplates(targets, cloneEffects(item.effects))) onedit();
		else createAdjustment(item.label, item.effects);
		if (item.entry) void videoLibrary.update(item.entry, { lastUsed: Date.now() });
		else videoLibrary.recordChoice(`${videoLibrary.scope}:effects:${item.id}`, item.label);
	}

	function startDrag(item: EffectItem, event: DragEvent): void {
		if (!event.dataTransfer) return;
		if (item.entry) {
			dragSavedEntry(event, item.entry);
			return;
		}
		const payload: EffectDragData = {
			type: 'timeline-effect',
			label: item.label,
			effects: cloneEffects(item.effects)
		};
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setData('application/json', JSON.stringify(payload));
		setEffectDragData(payload);
	}

	function startRename(entry: LibraryEntry): void {
		renaming = entry;
		renameOpen = true;
	}

	onDestroy(clearEffectDragData);
</script>

{#snippet thumb(item: EffectItem, active: boolean)}
	<EffectThumbnail
		effectId={item.effectId}
		effects={item.effectId ? undefined : item.effects}
		{active}
		class="size-full object-cover"
	/>
{/snippet}

{#snippet savedMenu(item: EffectItem)}
	{#if item.entry}<SavedMenuItems entry={item.entry} onrename={startRename} />{/if}
{/snippet}

{#snippet before()}
	<button
		type="button"
		class="mb-1 flex h-8 w-full items-center gap-2 rounded-md border border-dashed border-[var(--video-editor-border)] px-2 text-start text-xs text-[var(--video-editor-muted)] hover:border-[var(--video-editor-focus-border)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
		onpointerenter={(event) => (event.currentTarget.title = addAtPlayheadHint())}
		onclick={() => createAdjustment(m.video_editor_adjustment_layer())}
	>
		<ProtectedIcon icon="editor-layers" class="size-3.5" />
		<span>{m.video_editor_add_adjustment_layer()}</span>
	</button>
{/snippet}

{#snippet showAllFooter(_section: string)}
	<Button size="sm" variant="ghost" class="h-7 w-full text-xs" onclick={() => (showAll = true)}>
		{m.video_editor_gallery_show_all_effects({ count: extraCount })}
	</Button>
{/snippet}

<Gallery
	label={m.video_editor_effects()}
	{sections}
	bind:query
	searchPlaceholder={m.video_editor_effects_search()}
	{thumb}
	hint={() => applyOrAddHint(compatibleSelection())}
	onactivate={apply}
	ondragstart={startDrag}
	ondragend={clearEffectDragData}
	menu={savedMenu}
	hasMenu={(item) => Boolean(item.entry)}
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
