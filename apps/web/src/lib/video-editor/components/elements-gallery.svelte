<!--
	Rail Elements panel: one scrolling gallery with section chips for shapes,
	backgrounds, stickers, animations (LottieFiles) and timers. Every element is
	added at the playhead on click or at the drop point when dragged. Search
	covers every section; animations search LottieFiles remotely.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { EditorTabs } from '#lib/components/editor-density/index.ts';
	import { List as TabsList, Trigger as TabsTrigger } from '@openpost/ui/components/tabs';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
	import { BACKGROUND_PRESETS } from '#lib/video-editor/backgrounds/presets.ts';
	import { backgroundPresetLabel } from '#lib/video-editor/backgrounds/labels.ts';
	import { shaderBackgroundSupport } from '#lib/video-editor/backgrounds/shader-support.svelte.ts';
	import type { ProceduralBackground } from '#lib/video-editor/project/types.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import type { LibraryEntry } from '#lib/video-editor/library/types.ts';
	import { importRemoteLottie } from '#lib/video-editor/media/import.svelte.ts';
	import { commitImportedAsset } from '#lib/video-editor/media/commit-imported-asset.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import {
		fetchLottieAnimations,
		lottieFilesAttribution,
		type LottieBrowseCategory,
		type LottieFilesAnimation
	} from '#lib/video-editor/lottie/lottiefiles-api.ts';
	import {
		clearLottieDragData,
		writeLottieDragData
	} from '#lib/video-editor/lottie/lottie-drag.ts';
	import { SHAPE_PRESETS, type ShapePreset } from '#lib/video-editor/shapes/shape-presets.ts';
	import {
		fluentEmojiAttribution,
		fluentEmojiStickerFile,
		fluentEmojiStickerPreviewUrl,
		loadFluentEmojiCatalog,
		searchFluentEmojiStickers,
		FLUENT_EMOJI_SOURCE_URL,
		type FluentEmojiCatalog,
		type FluentEmojiSticker
	} from '#lib/video-editor/stickers/fluent-emoji.ts';
	import {
		clearStickerDragData,
		writeStickerDragData
	} from '#lib/video-editor/stickers/sticker-drag.ts';
	import { addTimer } from '#lib/video-editor/timers/actions.ts';
	import { videoTimerPresets } from '#lib/video-editor/timers/presets.ts';
	import type { TimerSettings } from '#lib/video-editor/timers/timer.ts';
	import { addBackgroundItem } from '#lib/video-editor/timeline/actions/backgrounds.ts';
	import { editorCommands } from '../commands/registry.ts';
	import { addShapeItem } from '#lib/video-editor/timeline/actions/items.ts';
	import { insertMediaAtFrame } from '#lib/video-editor/timeline/actions/insert-media.ts';
	import {
		backgroundGeneratedItemDragData,
		clearGeneratedItemDragData,
		shapeGeneratedItemDragData,
		writeGeneratedItemDragData
	} from '#lib/video-editor/timeline/generated-item-drag.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import BackgroundThumbnail from './background-thumbnail.svelte';
	import TimerThumbnail from './timer-thumbnail.svelte';
	import Gallery from './gallery/gallery.svelte';
	import { addAtPlayheadHint } from './gallery/gallery-hints';
	import type { GalleryItem, GallerySection } from './gallery/gallery-types';
	import RenameDialog from './gallery/rename-dialog.svelte';
	import {
		dragSavedEntry,
		renameSavedEntry,
		savedEntries,
		useSavedEntry
	} from './gallery/saved-entries';
	import SavedMenuItems from './gallery/saved-menu-items.svelte';

	let {
		projectId,
		oninserted,
		importAsset,
		loadStickers = loadFluentEmojiCatalog,
		fetchAnimations = fetchLottieAnimations,
		importAnimation = importRemoteLottie,
		commitAsset = commitImportedAsset
	}: {
		projectId: string;
		oninserted: (itemId: string) => void;
		importAsset?: ProjectAssetImporter;
		loadStickers?: typeof loadFluentEmojiCatalog;
		fetchAnimations?: typeof fetchLottieAnimations;
		importAnimation?: typeof importRemoteLottie;
		commitAsset?: typeof commitImportedAsset;
	} = $props();

	type ElementItem = GalleryItem &
		(
			| { kind: 'shape'; shape: ShapePreset }
			| { kind: 'background'; presetId: string; background: ProceduralBackground }
			| { kind: 'sticker'; sticker: FluentEmojiSticker }
			| { kind: 'lottie'; animation: LottieFilesAnimation }
			| { kind: 'timer'; timer: TimerSettings; entry?: LibraryEntry }
		);

	const LOTTIE_PAGE = 24;
	/** Previews shown per section in the combined view; the chip shows the rest. */
	const OVERVIEW_COUNT = 12;

	let query = $state('');
	let section = $state<string | null>(null);
	let stickerCatalog = $state.raw<FluentEmojiCatalog | null>(null);
	let stickerStatus = $state<'loading' | 'ready' | 'error'>('loading');
	let stickerError = $state('');
	let busyIds = $state.raw(new Set<string>());
	let failures = $state.raw<Record<string, string>>({});
	let lottieCategory = $state<LottieBrowseCategory>('featured');
	let lottieItems = $state.raw<LottieFilesAnimation[]>([]);
	let lottieStatus = $state<'loading' | 'ready' | 'error'>('loading');
	let lottieError = $state('');
	let lottieCursor: string | null = null;
	let lottieHasMore = false;
	let lottieController: AbortController | null = null;
	let lottieRequest = 0;
	const importedLottieMedia = new Map<string, string>();
	let renaming = $state<LibraryEntry | null>(null);
	let renameOpen = $state(false);

	const timerPresets = videoTimerPresets();
	const searching = $derived(query.trim() !== '');

	const shapeItems = SHAPE_PRESETS.map(
		(shape): ElementItem => ({
			id: `shape:${shape.id}`,
			label: shape.label(),
			kind: 'shape',
			shape
		})
	);
	const backgroundItems = $derived(
		BACKGROUND_PRESETS.map(
			(preset): ElementItem => ({
				id: `background:${preset.id}`,
				label: backgroundPresetLabel(preset.id),
				kind: 'background',
				presetId: preset.id,
				background: preset.background,
				disabledReason:
					preset.background.kind === 'shader' &&
					!shaderBackgroundSupport.isAvailable(preset.background.shader)
						? m.video_editor_shader_unavailable()
						: undefined
			})
		)
	);
	const stickers = $derived.by((): readonly FluentEmojiSticker[] => {
		if (!stickerCatalog) return [];
		if (searching) return searchFluentEmojiStickers(stickerCatalog, query);
		return section === 'stickers'
			? stickerCatalog.stickers
			: searchFluentEmojiStickers(stickerCatalog, '');
	});
	const timerItems = $derived([
		...savedEntries('timer').flatMap((entry): ElementItem[] =>
			entry.recipe.kind === 'timer'
				? [
						{
							id: `saved:${entry.id}`,
							label: entry.name,
							kind: 'timer',
							timer: entry.recipe.timer,
							entry
						}
					]
				: []
		),
		...timerPresets.map(
			(preset): ElementItem => ({
				id: `timer:${preset.timer.style}:${preset.timer.direction}`,
				label: preset.name,
				kind: 'timer',
				timer: preset.timer,
				favorite: {
					catalogId: `timer:${preset.timer.style}:${preset.timer.direction}`,
					recipe: { kind: 'timer', timer: preset.timer }
				}
			})
		)
	]);

	function overview<T>(items: readonly T[], sectionId: string): readonly T[] {
		return section === sectionId || searching ? items : items.slice(0, OVERVIEW_COUNT);
	}

	const sections = $derived.by((): GallerySection<ElementItem>[] => {
		const stickerItems = stickers.map(
			(sticker): ElementItem => ({
				id: `sticker:${sticker.name}`,
				label: sticker.label,
				kind: 'sticker',
				sticker,
				busy: busyIds.has(`sticker:${sticker.name}`)
			})
		);
		const animationItems = lottieItems.map(
			(animation): ElementItem => ({
				id: `lottie:${animation.id}`,
				label: animation.name,
				keywords: animation.author ?? undefined,
				kind: 'lottie',
				animation,
				busy: busyIds.has(`lottie:${animation.id}`),
				failure: failures[`lottie:${animation.id}`]
			})
		);
		return [
			{
				id: 'shapes',
				label: m.video_editor_shapes(),
				items: shapeItems,
				aspect: 1,
				minCardWidth: 76
			},
			{
				id: 'backgrounds',
				label: m.video_editor_backgrounds_title(),
				items: overview(backgroundItems, 'backgrounds'),
				footer: section !== 'backgrounds' && !searching && backgroundItems.length > OVERVIEW_COUNT
			},
			{
				id: 'stickers',
				label: m.video_editor_stickers(),
				items: overview(stickerItems, 'stickers'),
				aspect: 1,
				minCardWidth: 56,
				keepEmpty: stickerStatus !== 'ready',
				footer: stickerStatus === 'error' || (section !== 'stickers' && !searching)
			},
			{
				id: 'animations',
				label: m.video_editor_animations(),
				items: overview(animationItems, 'animations'),
				aspect: 1,
				minCardWidth: 88,
				keepEmpty: lottieStatus !== 'ready',
				footer:
					lottieStatus === 'error' ||
					(section !== 'animations' && !searching && animationItems.length > OVERVIEW_COUNT)
			},
			{
				id: 'timers',
				label: m.video_editor_timers(),
				items: timerItems,
				aspect: 4 / 3
			}
		];
	});

	onMount(() => {
		shaderBackgroundSupport.check();
		void loadStickerCatalog();
	});

	async function loadStickerCatalog(): Promise<void> {
		stickerStatus = 'loading';
		stickerError = '';
		try {
			stickerCatalog = await loadStickers();
			stickerStatus = 'ready';
		} catch (cause) {
			stickerError = toUserMessage(cause, m.video_editor_stickers_load_failed());
			stickerStatus = 'error';
		}
	}

	async function loadLottie(reset: boolean, search: string, category: LottieBrowseCategory) {
		if (!reset && (!lottieHasMore || lottieStatus === 'loading')) return;
		lottieController?.abort();
		const controller = new AbortController();
		lottieController = controller;
		const request = ++lottieRequest;
		lottieStatus = 'loading';
		lottieError = '';
		try {
			const page = await fetchAnimations({
				category,
				query: search,
				after: reset ? null : lottieCursor,
				first: LOTTIE_PAGE,
				signal: controller.signal
			});
			if (controller.signal.aborted || request !== lottieRequest) return;
			lottieItems = reset ? page.items : [...lottieItems, ...page.items];
			lottieCursor = page.endCursor;
			lottieHasMore = page.hasNextPage;
			lottieStatus = 'ready';
		} catch (cause) {
			if (controller.signal.aborted || request !== lottieRequest) return;
			lottieStatus = 'error';
			lottieError = toUserMessage(cause, m.video_editor_lottiefiles_error());
		}
	}

	// LottieFiles is searched remotely: debounce the query, refetch on category change.
	$effect(() => {
		const search = query.trim();
		const category = lottieCategory;
		const timeout = window.setTimeout(
			() => void loadLottie(true, search, category),
			search ? 300 : 0
		);
		return () => window.clearTimeout(timeout);
	});

	onDestroy(() => lottieController?.abort());

	function withBusy(id: string, busy: boolean): void {
		const next = new Set(busyIds);
		if (busy) next.add(id);
		else next.delete(id);
		busyIds = next;
	}

	async function addSticker(item: ElementItem & { kind: 'sticker' }): Promise<void> {
		if (busyIds.has(item.id) || !projectId) return;
		withBusy(item.id, true);
		try {
			const committed = await commitAsset(fluentEmojiStickerFile(item.sticker), {
				projectId,
				attribution: fluentEmojiAttribution(item.sticker),
				tags: ['sticker', 'fluent-emoji'],
				insertAtFrame: timelineStore.currentFrame,
				label: item.sticker.label,
				importAsset
			});
			oninserted(committed.itemId);
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_sticker_add_failed()), 'error');
		} finally {
			withBusy(item.id, false);
		}
	}

	async function addAnimation(item: ElementItem & { kind: 'lottie' }): Promise<void> {
		if (busyIds.has(item.id)) return;
		const frame = timelineStore.currentFrame;
		withBusy(item.id, true);
		const { [item.id]: _previous, ...rest } = failures;
		failures = rest;
		try {
			const mediaId =
				importedLottieMedia.get(item.id) ??
				(await importAnimation({
					projectId,
					url: item.animation.lottieUrl,
					fileName: item.animation.name,
					attribution: lottieFilesAttribution(item.animation),
					importAsset
				}));
			importedLottieMedia.set(item.id, mediaId);
			const media = mediaPool.get(mediaId);
			if (media) oninserted(insertMediaAtFrame(media, frame));
		} catch (cause) {
			failures = {
				...failures,
				[item.id]: toUserMessage(cause, m.video_editor_lottiefiles_import_error())
			};
		} finally {
			withBusy(item.id, false);
		}
	}

	async function activate(item: ElementItem): Promise<void> {
		switch (item.kind) {
			case 'shape':
				if (['arrow', 'highlight', 'spotlight'].includes(item.shape.type)) {
					const result = await editorCommands.invoke('callout.add', { type: item.shape.type });
					if (result.ok && 'itemId' in result && timelineStore.itemById.has(String(result.itemId)))
						oninserted(String(result.itemId));
				} else oninserted(addShapeItem(item.shape.type, item.shape.label(), item.shape.style));
				return;
			case 'background':
				oninserted(addBackgroundItem(item.presetId));
				return;
			case 'sticker':
				return addSticker(item);
			case 'lottie':
				return addAnimation(item);
			case 'timer': {
				if (item.entry) {
					const ids = await useSavedEntry(item.entry, { selectedIds: [], importAsset });
					if (ids[0]) oninserted(ids[0]);
					return;
				}
				oninserted(addTimer(item.timer, item.label));
				videoLibrary.recordChoice(
					`${videoLibrary.scope}:timer:${item.timer.style}:${item.timer.direction}`,
					item.label
				);
			}
		}
	}

	function startDrag(item: ElementItem, event: DragEvent): void {
		const transfer = event.dataTransfer;
		if (!transfer) return;
		switch (item.kind) {
			case 'shape':
				writeGeneratedItemDragData(
					transfer,
					shapeGeneratedItemDragData(item.shape.label(), item.shape.type, item.shape.style)
				);
				return;
			case 'background':
				writeGeneratedItemDragData(
					transfer,
					backgroundGeneratedItemDragData(item.label, item.presetId)
				);
				return;
			case 'sticker':
				writeStickerDragData(transfer, item.sticker);
				return;
			case 'lottie':
				writeLottieDragData(transfer, item.animation);
				return;
			case 'timer':
				if (item.entry) dragSavedEntry(event, item.entry);
				else
					writeGeneratedItemDragData(transfer, {
						version: 1,
						kind: 'timer',
						label: item.label,
						timer: item.timer
					});
		}
	}

	function endDrag(): void {
		clearGeneratedItemDragData();
		clearStickerDragData();
		clearLottieDragData();
	}

	function startRename(entry: LibraryEntry): void {
		renaming = entry;
		renameOpen = true;
	}

	const LOTTIE_CATEGORIES = [
		{ id: 'featured', label: m.video_editor_lottiefiles_featured },
		{ id: 'popular', label: m.video_editor_lottiefiles_popular },
		{ id: 'recent', label: m.video_editor_lottiefiles_recent }
	] satisfies { id: LottieBrowseCategory; label: () => string }[];
</script>

{#snippet thumb(item: ElementItem, active: boolean)}
	{#if item.kind === 'shape'}
		<span class="element-icon" aria-hidden="true">
			{#if item.shape.style?.fillType === 'linear'}
				<span
					class="size-7 rounded"
					style:background={`linear-gradient(135deg, ${item.shape.style.gradientStartColor}, ${item.shape.style.gradientEndColor})`}
				></span>
			{:else if item.shape.style?.fillColor}
				<span class="size-7 rounded" style:background={item.shape.style.fillColor}></span>
			{:else}
				<svg viewBox="0 0 24 24" class="size-7">
					<path
						d={item.shape.path}
						fill-rule={item.shape.type === 'spotlight' ? 'evenodd' : undefined}
						class={item.shape.type === 'path' || item.shape.type === 'highlight'
							? 'shape-outline'
							: 'shape-fill'}
						stroke-width="1.25"
						stroke-linejoin="round"
					/>
				</svg>
			{/if}
		</span>
	{:else if item.kind === 'background'}
		<BackgroundThumbnail
			background={item.background}
			{active}
			onfailure={() => {
				if (item.background.kind === 'shader')
					shaderBackgroundSupport.reportFailure(item.background.shader);
			}}
		/>
	{:else if item.kind === 'sticker'}
		<span class="element-icon">
			<img
				src={fluentEmojiStickerPreviewUrl(item.sticker)}
				alt=""
				class="size-3/5 object-contain"
				loading="lazy"
				decoding="async"
			/>
		</span>
	{:else if item.kind === 'lottie'}
		<span class="element-icon" style:background-color={item.animation.bgColor ?? undefined}>
			{#if active && item.animation.gifUrl}
				<img src={item.animation.gifUrl} alt="" class="size-full object-contain" />
			{:else if item.animation.posterUrl}
				<img
					src={item.animation.posterUrl}
					alt=""
					class="size-full object-contain"
					loading="lazy"
					decoding="async"
				/>
			{/if}
		</span>
	{:else}
		<TimerThumbnail timer={item.timer} />
	{/if}
{/snippet}

{#snippet savedMenu(item: ElementItem)}
	{#if item.kind === 'timer' && item.entry}
		<SavedMenuItems entry={item.entry} onrename={startRename} />
	{/if}
{/snippet}

{#snippet sectionFooter(sectionId: string)}
	{#if sectionId === 'stickers' && stickerStatus === 'error'}
		<p class="flex h-full items-center gap-2 text-[11px] text-[var(--video-editor-danger-text)]">
			<span class="min-w-0 truncate">{stickerError}</span>
			<Button size="xs" variant="outline" onclick={loadStickerCatalog}>{m.common_retry()}</Button>
		</p>
	{:else if sectionId === 'animations' && lottieStatus === 'error'}
		<p class="flex h-full items-center gap-2 text-[11px] text-[var(--video-editor-danger-text)]">
			<span class="min-w-0 truncate">{lottieError}</span>
			<Button
				size="xs"
				variant="outline"
				onclick={() => void loadLottie(true, query.trim(), lottieCategory)}
				>{m.common_retry()}</Button
			>
		</p>
	{:else if (sectionId === 'stickers' && stickerStatus === 'loading') || (sectionId === 'animations' && lottieStatus === 'loading' && lottieItems.length === 0)}
		<p class="flex h-full items-center text-[11px] text-[var(--video-editor-muted)]" role="status">
			{m.common_loading()}
		</p>
	{:else}
		<Button
			size="sm"
			variant="ghost"
			class="h-7 w-full text-xs"
			onclick={() => (section = sectionId)}
		>
			{m.common_show_more()}
		</Button>
	{/if}
{/snippet}

{#snippet lottieFilter()}
	<p class="mb-1.5 text-xs font-medium">{m.video_editor_animations()}</p>
	<EditorTabs
		value={lottieCategory}
		onValueChange={(value) =>
			(lottieCategory =
				LOTTIE_CATEGORIES.find((category) => category.id === value)?.id ?? 'featured')}
	>
		<TabsList aria-label={m.video_editor_animations()}>
			{#each LOTTIE_CATEGORIES as category (category.id)}
				<TabsTrigger value={category.id}>{category.label()}</TabsTrigger>
			{/each}
		</TabsList>
	</EditorTabs>
{/snippet}

{#snippet footer()}
	{#if section === 'animations'}
		<span>{m.video_editor_lottiefiles_license()}</span>
		<a
			href="https://lottiefiles.com/page/license"
			target="_blank"
			rel="noreferrer"
			class="ms-1 underline hover:text-[var(--video-editor-text)]"
			>{m.video_editor_lottiefiles_license_link()}</a
		>
	{:else}
		<a
			href={FLUENT_EMOJI_SOURCE_URL}
			target="_blank"
			rel="noreferrer"
			class="hover:text-[var(--video-editor-text)]">{m.video_editor_stickers_source()}</a
		>
	{/if}
{/snippet}

<Gallery
	label={m.video_editor_tool_elements()}
	{sections}
	bind:query
	bind:section
	searchPlaceholder={m.video_editor_elements_search()}
	{thumb}
	hint={() => addAtPlayheadHint()}
	onactivate={activate}
	ondragstart={startDrag}
	ondragend={endDrag}
	menu={savedMenu}
	hasMenu={(item) => item.kind === 'timer' && Boolean(item.entry)}
	filter={section === 'animations' ? lottieFilter : undefined}
	filterActive={lottieCategory !== 'featured'}
	{sectionFooter}
	footer={section === 'animations' || section === 'stickers' ? footer : undefined}
	onreachend={section === 'animations'
		? () => void loadLottie(false, query.trim(), lottieCategory)
		: undefined}
/>
{#if renaming}
	{@const entry = renaming}
	<RenameDialog
		bind:open={renameOpen}
		name={entry.name}
		onrename={(name) => renameSavedEntry(entry, name)}
	/>
{/if}

<style>
	.element-icon {
		display: grid;
		width: 100%;
		height: 100%;
		place-items: center;
	}
	.shape-fill {
		fill: var(--video-editor-primary);
		stroke: var(--video-editor-text);
	}
	.shape-outline {
		fill: none;
		stroke: var(--video-editor-text);
	}
</style>
