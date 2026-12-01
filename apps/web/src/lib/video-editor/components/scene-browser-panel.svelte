<script lang="ts">
	import { isAbortError } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import { onDestroy, onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import SelectRow from '#lib/components/editor-density/select-row.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { nearestColorFamily } from '#lib/video-editor/media/scene-search/color-boost.ts';
	import { isSceneAnalyzableMedia } from '#lib/video-editor/media/scene-search/scene-analysis-client.ts';
	import { sceneBrowser } from '#lib/video-editor/media/scene-search/scene-browser.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { insertSceneAtPlayhead } from '#lib/video-editor/media/scene-search/scene-insert.ts';
	import {
		clearSceneDragData,
		setSceneDragData
	} from '#lib/video-editor/media/scene-search/scene-drag.ts';
	import {
		clusterPaletteEntries,
		flattenLibraryPalettes
	} from '#lib/video-editor/media/scene-search/library-palette.ts';
	import type { MediaScene } from '#lib/video-editor/media/scene-search/types.ts';
	import { formatMediaDuration } from '#lib/media-duration.ts';
	import SceneThumbnail from './scene-thumbnail.svelte';
	import Gallery from './gallery/gallery.svelte';
	import { addAtPlayheadHint } from './gallery/gallery-hints';
	import type { GalleryItem, GallerySection } from './gallery/gallery-types';

	interface SceneItem extends GalleryItem {
		scene: MediaScene;
	}

	let batchBusy = $state(false);
	let analysisFailed = $state(false);
	let queryTimer: ReturnType<typeof setTimeout> | null = null;
	const scenes = $derived(sceneBrowser.rankedScenes());
	const analyzableMedia = $derived(mediaPool.mediaList.filter(isSceneAnalyzableMedia));
	const activeProgress = $derived.by(() => {
		const id = sceneBrowser.analyzingMediaIds[0];
		if (!id) return null;
		return { id, media: mediaPool.get(id), progress: sceneBrowser.progress(id) };
	});
	const sceneItems = $derived(
		scenes.flatMap((ranked): SceneItem[] => {
			const scene = sceneBrowser.getScene(ranked.id);
			return scene
				? [
						{
							id: scene.id,
							label: scene.text || m.video_editor_scene_label({ number: scene.index + 1 }),
							scene
						}
					]
				: [];
		})
	);
	const sections = $derived<GallerySection<SceneItem>[]>([
		{ id: 'scenes', label: m.video_editor_scenes(), items: sceneItems, hideHeading: true }
	]);
	const summary = $derived(
		`${
			scenes.length === 1
				? m.video_editor_scene_count_one({ count: 1 })
				: m.video_editor_scene_count_many({ count: scenes.length })
		} · ${
			sceneBrowser.analyzedMediaIds.length === 1
				? m.video_editor_scene_media_count_one({ count: 1 })
				: m.video_editor_scene_media_count_many({ count: sceneBrowser.analyzedMediaIds.length })
		}`
	);
	const filterActive = $derived(
		Boolean(sceneBrowser.scope) ||
			sceneBrowser.colorMode ||
			editorSettings.captionSearchMode === 'semantic' ||
			sceneBrowser.sortMode !== 'relevance'
	);
	const libraryColors = $derived(
		clusterPaletteEntries(flattenLibraryPalettes(sceneBrowser.allPalettes), 10)
	);

	$effect(() => {
		for (const media of analyzableMedia) void sceneBrowser.load(media.id);
	});

	$effect(() => {
		const query = sceneBrowser.query;
		// Keyword mode is a deterministic ranking path: skip embedding work entirely
		// so matching costs nothing and results never depend on model downloads.
		if (editorSettings.captionSearchMode !== 'semantic') return;
		if (queryTimer) clearTimeout(queryTimer);
		queryTimer = setTimeout(() => void sceneBrowser.prepareSemanticQuery(query), 180);
		return () => {
			if (queryTimer) clearTimeout(queryTimer);
		};
	});

	onMount(() => void sceneBrowser.loadAll());
	onDestroy(clearSceneDragData);

	async function analyze(force: boolean): Promise<void> {
		if (batchBusy || analyzableMedia.length === 0) return;
		batchBusy = true;
		analysisFailed = false;
		try {
			await sceneBrowser.analyzeBatch(force);
		} catch (error) {
			if (!isAbortError(error)) analysisFailed = true;
		} finally {
			batchBusy = false;
		}
	}

	function addScene(item: SceneItem): void {
		const media = mediaPool.get(item.scene.mediaId);
		if (!media) return;
		insertSceneAtPlayhead(item.scene, media);
		editorSession.scheduleAutosave();
	}

	function cancelAnalysis(): void {
		const mediaId = sceneBrowser.analyzingMediaIds[0];
		if (mediaId) sceneBrowser.cancel(mediaId);
	}

	function searchColor(swatch: { l: number; a: number; b: number }): void {
		if (sceneBrowser.colorMode) {
			sceneBrowser.referencePalette = [{ ...swatch, weight: 1 }];
			sceneBrowser.sortMode = 'relevance';
			return;
		}
		const family = nearestColorFamily(swatch);
		if (!family) return;
		sceneBrowser.scope = null;
		sceneBrowser.query = family;
		sceneBrowser.sortMode = 'relevance';
	}

	function findSimilarPalette(scene: MediaScene): void {
		if (!scene.palette?.length) return;
		sceneBrowser.referencePalette = scene.palette.map((entry) => ({ ...entry }));
		sceneBrowser.colorMode = true;
		sceneBrowser.sortMode = 'relevance';
	}

	function startSceneDrag(item: SceneItem, event: DragEvent): void {
		if (!event.dataTransfer) return;
		const payload = { type: 'timeline-scene' as const, scene: $state.snapshot(item.scene) };
		setSceneDragData(payload);
		event.dataTransfer.effectAllowed = 'copy';
		event.dataTransfer.setData('application/json', JSON.stringify(payload));
	}
</script>

{#snippet thumb(item: SceneItem, _active: boolean)}
	<span class="relative block size-full">
		<SceneThumbnail
			relPath={item.scene.thumbRelPath}
			revision={sceneBrowser.analysis(item.scene.mediaId)?.analyzedAt}
		/>
		<span
			class="absolute end-1 bottom-1 rounded bg-[var(--video-editor-overlay)] px-1 font-mono text-[10px] text-[var(--video-editor-overlay-text)]"
		>
			{formatMediaDuration(item.scene.startSec)}
		</span>
	</span>
{/snippet}

{#snippet sceneMenu(item: SceneItem)}
	<DropdownMenu.Item onclick={() => addScene(item)}>{m.video_editor_scene_add()}</DropdownMenu.Item>
	{#if item.scene.palette?.length}
		<DropdownMenu.Item onclick={() => findSimilarPalette(item.scene)}
			>{m.video_editor_scene_palette_similar()}</DropdownMenu.Item
		>
	{/if}
{/snippet}

{#snippet filter()}
	<div class="flex flex-col gap-2 text-xs">
		<SegmentedControl
			label={m.video_editor_scene_search_mode()}
			value={editorSettings.captionSearchMode === 'semantic' ? 'semantic' : 'keyword'}
			options={[
				{
					value: 'keyword',
					label: m.video_editor_scene_search_mode_keyword(),
					title: m.video_editor_scene_search_mode_keyword_description()
				},
				{
					value: 'semantic',
					label: m.video_editor_scene_search_mode_semantic(),
					title: m.video_editor_scene_search_mode_semantic_description()
				}
			]}
			onchange={(value) => editorSettings.set('captionSearchMode', value)}
		/>
		<SelectRow
			label={m.video_editor_scene_scope()}
			value={sceneBrowser.scope ?? ''}
			options={[
				{ value: '', label: m.video_editor_scene_scope_all() },
				...sceneBrowser.analyzedMediaIds.map((mediaId) => ({
					value: mediaId,
					label: mediaPool.get(mediaId)?.fileName ?? mediaId
				}))
			]}
			onchange={(value) => (sceneBrowser.scope = value || null)}
		/>
		<SelectRow
			label={m.video_editor_scene_sort()}
			value={sceneBrowser.sortMode}
			options={[
				{ value: 'relevance', label: m.video_editor_scene_sort_relevance() },
				{ value: 'time', label: m.video_editor_scene_sort_time() },
				{ value: 'name', label: m.video_editor_scene_sort_name() }
			]}
			onchange={(value) =>
				(sceneBrowser.sortMode = value === 'time' || value === 'name' ? value : 'relevance')}
		/>
		<Button
			size="sm"
			variant={sceneBrowser.colorMode ? 'secondary' : 'outline'}
			aria-pressed={sceneBrowser.colorMode}
			onclick={() => (sceneBrowser.colorMode = !sceneBrowser.colorMode)}
			>{m.video_editor_scene_colors()}</Button
		>
		{#if sceneBrowser.colorMode && libraryColors.length > 0}
			<div class="space-y-1" role="group" aria-label={m.video_editor_scene_library_colors()}>
				<div class="flex items-center justify-between text-[11px] text-[var(--video-editor-muted)]">
					<span>{m.video_editor_scene_library_colors()}</span>
					{#if sceneBrowser.referencePalette}
						<button
							type="button"
							class="hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							onclick={() => (sceneBrowser.referencePalette = null)}
						>
							{m.video_editor_scene_palette_clear()}
						</button>
					{/if}
				</div>
				<div class="grid grid-cols-10 gap-1">
					{#each libraryColors as swatch, index (index)}
						<button
							type="button"
							class="aspect-square rounded-sm border border-[var(--video-editor-border)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
							style:background={`lab(${swatch.l}% ${swatch.a} ${swatch.b})`}
							aria-label={m.video_editor_scene_palette_search()}
							onclick={() => searchColor(swatch)}
						></button>
					{/each}
				</div>
			</div>
		{/if}
		<div class="flex gap-1 border-t border-[var(--video-editor-border)] pt-2">
			<Button
				size="sm"
				variant="outline"
				class="flex-1"
				disabled={batchBusy || analyzableMedia.length === 0}
				onclick={() => analyze(false)}>{m.video_editor_scene_analyze()}</Button
			>
			<Button
				size="sm"
				variant="ghost"
				disabled={batchBusy || analyzableMedia.length === 0}
				onclick={() => analyze(true)}>{m.video_editor_scene_reanalyze()}</Button
			>
		</div>
	</div>
{/snippet}

{#snippet failure()}
	{#if analysisFailed}
		<InlineNotice
			tone="error"
			size="compact"
			class="mb-2"
			message={m.video_editor_scene_find_failed()}
		>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => analyze(false)}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{/if}
{/snippet}

{#snippet before()}
	{@render failure()}
	{#if activeProgress?.progress}
		<div class="mb-2 space-y-1" aria-live="polite">
			<div
				class="flex items-center justify-between gap-2 text-[11px] text-[var(--video-editor-muted)]"
			>
				<span class="truncate"
					>{m.video_editor_scene_analyzing({
						name: activeProgress.media?.fileName ?? '',
						progress: activeProgress.progress.percent
					})}</span
				>
				<button
					type="button"
					class="shrink-0 hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
					onclick={cancelAnalysis}
				>
					{m.video_editor_analysis_cancel()}
				</button>
			</div>
			<div class="h-1 overflow-hidden rounded-full bg-[var(--video-editor-control)]">
				<div
					class="h-full rounded-full bg-[var(--video-editor-primary)] transition-[width]"
					style:width={`${activeProgress.progress.percent}%`}
				></div>
			</div>
		</div>
	{/if}
	{#if sceneBrowser.totalScenes > 0}
		<p class="mb-1 text-[11px] text-[var(--video-editor-muted)]">{summary}</p>
	{/if}
{/snippet}

{#if sceneBrowser.totalScenes === 0 && !activeProgress?.progress}
	<div class="p-2">
		{@render failure()}
		<EmptyState
			themeIconRole="sparkles"
			title={m.video_editor_scene_empty_title()}
			description={analyzableMedia.length > 0 ? undefined : m.video_editor_scene_empty_no_media()}
			actionLabel={analyzableMedia.length > 0 && !batchBusy
				? m.video_editor_scene_find()
				: undefined}
			onAction={() => analyze(false)}
			variant="muted"
			size="sm"
			headingLevel={3}
		/>
		{#if batchBusy}
			<p
				class="mt-2 flex items-center gap-2 text-xs text-[var(--video-editor-muted)]"
				role="status"
			>
				<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
				{m.common_loading()}
			</p>
		{/if}
	</div>
{:else}
	<Gallery
		label={m.video_editor_scenes()}
		{sections}
		bind:query={sceneBrowser.query}
		localSearch={false}
		chips={false}
		searchPlaceholder={m.video_editor_scene_search()}
		{thumb}
		hint={() => addAtPlayheadHint()}
		onactivate={addScene}
		ondragstart={startSceneDrag}
		ondragend={clearSceneDragData}
		menu={sceneMenu}
		{filter}
		{filterActive}
		{before}
	/>
{/if}
