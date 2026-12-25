/**
 * Saved library items as a "Saved" section at the top of the gallery they
 * belong to: effects, text styles, timers, transitions and timeline
 * selections. Favourited catalogue items share the library store but keep
 * their catalogue id (`<scope>:<catalogId>`), so only user-saved entries count.
 */
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import { toUserMessage } from '#lib/errors.ts';
import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
import { applyLibraryEntry } from '../../library/apply';
import { videoLibrary } from '../../library/library-store.svelte';
import type { LibraryEntry, LibraryRecipe } from '../../library/types';
import { writeGeneratedItemDragData } from '../../timeline/generated-item-drag';
import { setEffectDragData } from '../../timeline/effect-drop';
import { setTransitionDragData, TRANSITION_DRAG_MIME } from '../../timeline/transition-drop';

export type SavedKind = 'effects' | 'text' | 'timer' | 'transition' | 'selection';

function recipeKind(recipe: LibraryRecipe): SavedKind | null {
	switch (recipe.kind) {
		case 'effects':
			return 'effects';
		case 'text':
		case 'text-style':
			return 'text';
		case 'timer':
			return 'timer';
		case 'transition':
			return 'transition';
		case 'selection': {
			const items = recipe.project.timeline?.items ?? [];
			if (items.length === 1 && items[0]?.timer) return 'timer';
			if (items.length === 1 && items[0]?.type === 'text') return 'text';
			return 'selection';
		}
		default:
			return null;
	}
}

function isSavedEntry(entry: LibraryEntry, scope = videoLibrary.scope): boolean {
	return !entry.id.startsWith(`${scope}:`);
}

export function savedEntries(kind: SavedKind): LibraryEntry[] {
	return videoLibrary.entries.filter(
		(entry) => isSavedEntry(entry) && recipeKind(entry.recipe) === kind
	);
}

export async function useSavedEntry(
	entry: LibraryEntry,
	options: { selectedIds: string[]; importAsset?: ProjectAssetImporter }
): Promise<string[]> {
	const ids = await applyLibraryEntry(structuredClone(entry), options);
	await videoLibrary.update(entry, { lastUsed: Date.now() });
	return ids;
}

export async function renameSavedEntry(entry: LibraryEntry, name: string): Promise<void> {
	await videoLibrary.update(entry, { name });
}

export async function removeSavedEntry(entry: LibraryEntry): Promise<void> {
	const copy = structuredClone(entry);
	try {
		await videoLibrary.remove(entry);
		showToast(m.video_editor_library_remove({ name: entry.name }), 'neutral', {
			actionLabel: m.common_undo(),
			onAction: () => {
				void videoLibrary
					.restore(copy)
					.catch((cause) =>
						showToast(toUserMessage(cause, m.video_editor_library_failed()), 'error')
					);
			}
		});
	} catch (cause) {
		showToast(toUserMessage(cause, m.video_editor_library_failed()), 'error');
	}
}

export function dragSavedEntry(event: DragEvent, entry: LibraryEntry): void {
	if (!event.dataTransfer) return;
	const { recipe } = entry;
	if ((recipe.kind === 'transition' || recipe.kind === 'effects') && recipe.definitions) {
		// Bringing these into the project takes a moment, which a drop cannot wait for.
		event.preventDefault();
		return;
	}
	event.dataTransfer.effectAllowed = 'copy';
	if (entry.recipe.kind === 'transition') {
		const data = {
			presentation: entry.recipe.presentation,
			direction: entry.recipe.direction,
			label: entry.name
		};
		setTransitionDragData(data);
		event.dataTransfer.setData(TRANSITION_DRAG_MIME, JSON.stringify(data));
		return;
	}
	if (entry.recipe.kind === 'effects') {
		const data = {
			type: 'timeline-effect' as const,
			label: entry.name,
			effects: structuredClone(entry.recipe.effects)
		};
		setEffectDragData(data);
		event.dataTransfer.setData('application/json', JSON.stringify(data));
		return;
	}
	writeGeneratedItemDragData(event.dataTransfer, {
		version: 1,
		kind: 'library',
		label: entry.name,
		entryId: entry.id
	});
}
