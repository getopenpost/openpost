<!--
	Rail Text panel: "Add text" first, then titles, lower thirds and callouts,
	with saved styles on top. A click restyles the selected text item, or adds
	the template at the playhead when the selected text is not on screen there.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import type { LibraryEntry } from '#lib/video-editor/library/types.ts';
	import {
		addTextItemAtFrame,
		addTextTemplateItem
	} from '#lib/video-editor/timeline/actions/items.ts';
	import { applyTextStylePreset } from '#lib/video-editor/timeline/actions/text-layout.ts';
	import {
		clearGeneratedItemDragData,
		textGeneratedItemDragData,
		writeGeneratedItemDragData
	} from '#lib/video-editor/timeline/generated-item-drag.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
	import type { TextStylePresetId } from '#lib/video-editor/project/types.ts';
	import { TEXT_STYLE_PRESETS } from '#lib/video-editor/typography/text-style-presets.ts';
	import { localizedTextStylePresetCopy } from '#lib/video-editor/typography/text-style-preset-copy.ts';
	import Gallery from './gallery/gallery.svelte';
	import { addAtPlayheadHint, applyToHint } from './gallery/gallery-hints';
	import type { GalleryItem, GallerySection } from './gallery/gallery-types';
	import RenameDialog from './gallery/rename-dialog.svelte';
	import {
		dragSavedEntry,
		renameSavedEntry,
		savedEntries,
		useSavedEntry
	} from './gallery/saved-entries';
	import SavedMenuItems from './gallery/saved-menu-items.svelte';
	import TextStyleThumbnail from './text-style-thumbnail.svelte';

	let {
		oninserted,
		importAsset,
		selectedTextItemId = null,
		onapplied = () => {}
	}: {
		oninserted: (itemId: string) => void;
		importAsset?: ProjectAssetImporter;
		selectedTextItemId?: string | null;
		onapplied?: () => void;
	} = $props();

	type TextPurpose = 'titles' | 'lower-thirds' | 'callouts';
	/** Purpose groups replace the old line-count groups ("2 spans"). */
	const PURPOSE = {
		'clean-title': 'titles',
		poster: 'titles',
		cinematic: 'titles',
		neon: 'titles',
		'headline-stack': 'titles',
		'launch-stack': 'titles',
		'lower-third': 'lower-thirds',
		'speaker-card': 'lower-thirds',
		'event-card': 'lower-thirds',
		'outline-pill': 'callouts',
		quote: 'callouts',
		'breaking-update': 'callouts',
		badge: 'callouts'
	};

	interface TextItem extends GalleryItem {
		kind: string;
		presetId?: TextStylePresetId;
		sample: { eyebrow?: string; title: string; subtitle?: string };
		entry?: LibraryEntry;
	}

	let query = $state('');
	let renaming = $state<LibraryEntry | null>(null);
	let renameOpen = $state(false);

	const presetItems = TEXT_STYLE_PRESETS.map((preset): TextItem => {
		const copy = localizedTextStylePresetCopy(preset.id);
		return {
			id: preset.id,
			label: copy.label,
			kind: preset.previewKind,
			presetId: preset.id,
			sample: copy.sample,
			favorite: { catalogId: `text:${preset.id}`, recipe: { kind: 'text', presetId: preset.id } }
		};
	});
	const addTextCard: TextItem = {
		id: 'add-text',
		label: m.video_editor_add_text(),
		kind: 'add',
		sample: { title: m.video_editor_text_default_label() }
	};

	const sections = $derived.by((): GallerySection<TextItem>[] => [
		{
			id: 'saved',
			label: m.video_editor_text_saved_styles(),
			items: savedEntries('text').map((entry) => ({
				id: `saved:${entry.id}`,
				label: entry.name,
				kind: 'saved',
				sample: { title: entry.name },
				entry
			}))
		},
		{
			id: 'titles',
			label: m.video_editor_text_titles(),
			items: [
				addTextCard,
				...presetItems.filter((item) => item.presetId && PURPOSE[item.presetId] === 'titles')
			]
		},
		{
			id: 'lower-thirds',
			label: m.video_editor_text_lower_thirds(),
			items: presetItems.filter(
				(item) => item.presetId && PURPOSE[item.presetId] === 'lower-thirds'
			)
		},
		{
			id: 'callouts',
			label: m.video_editor_text_callouts(),
			items: presetItems.filter((item) => item.presetId && PURPOSE[item.presetId] === 'callouts')
		}
	]);

	function selectedText() {
		const item = selectedTextItemId ? timelineStore.itemById.get(selectedTextItemId) : undefined;
		if (item?.type !== 'text') return undefined;
		// Text that is off screen must not change behind someone's back.
		const frame = timelineStore.currentFrame;
		return frame >= item.from && frame < item.from + item.durationInFrames ? item : undefined;
	}

	function hint(item: TextItem): string {
		const target = selectedText();
		if (item.kind === 'add' || !target) return addAtPlayheadHint();
		if (isTrackEffectivelyLocked(target.trackId, timelineStore.tracks))
			return m.video_editor_gallery_selection_locked();
		return applyToHint([target.id]);
	}

	async function activate(item: TextItem): Promise<void> {
		if (item.kind === 'add') {
			oninserted(addTextItemAtFrame(m.video_editor_text_default_label()));
			return;
		}
		if (item.entry) {
			const ids = await useSavedEntry(item.entry, {
				selectedIds: selectedText() ? [selectedText()!.id] : [],
				importAsset
			});
			if (ids[0]) oninserted(ids[0]);
			onapplied();
			return;
		}
		const presetId = item.presetId;
		if (!presetId) return;
		const copy = localizedTextStylePresetCopy(presetId);
		const target = selectedText();
		videoLibrary.recordChoice(`${videoLibrary.scope}:text:${presetId}`, item.label);
		if (target) {
			if (isTrackEffectivelyLocked(target.trackId, timelineStore.tracks)) return;
			const size = {
				width: editorSession.project?.metadata.width ?? 1920,
				height: editorSession.project?.metadata.height ?? 1080
			};
			if (applyTextStylePreset(target.id, presetId, size, 1, copy)) onapplied();
			return;
		}
		oninserted(addTextTemplateItem(presetId, copy));
	}

	function startDrag(item: TextItem, event: DragEvent): void {
		if (!event.dataTransfer) return;
		if (item.entry) {
			dragSavedEntry(event, item.entry);
			return;
		}
		writeGeneratedItemDragData(
			event.dataTransfer,
			item.kind === 'add'
				? textGeneratedItemDragData(m.video_editor_text_default_label())
				: textGeneratedItemDragData(item.label, item.presetId)
		);
	}

	function startRename(entry: LibraryEntry): void {
		renaming = entry;
		renameOpen = true;
	}
</script>

{#snippet thumb(item: TextItem, active: boolean)}
	<TextStyleThumbnail
		kind={item.kind}
		eyebrow={item.sample.eyebrow}
		title={item.sample.title}
		subtitle={item.sample.subtitle}
		{active}
	/>
{/snippet}

{#snippet savedMenu(item: TextItem)}
	{#if item.entry}<SavedMenuItems entry={item.entry} onrename={startRename} />{/if}
{/snippet}

<Gallery
	label={m.common_templates()}
	{sections}
	bind:query
	searchPlaceholder={m.common_search_templates()}
	{thumb}
	{hint}
	onactivate={activate}
	ondragstart={startDrag}
	ondragend={clearGeneratedItemDragData}
	menu={savedMenu}
	hasMenu={(item) => Boolean(item.entry)}
/>
{#if renaming}
	{@const entry = renaming}
	<RenameDialog
		bind:open={renameOpen}
		name={entry.name}
		onrename={(name) => renameSavedEntry(entry, name)}
	/>
{/if}
