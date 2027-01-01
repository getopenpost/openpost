<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { stockMediaKindsForProviders } from '#lib/stock-media-kinds.ts';
	import {
		downloadStockAsset,
		listStockProviders,
		resolveStockAsset,
		searchStockMedia,
		StockMediaDownloadError,
		type StockAsset,
		type StockMediaSearchInput,
		type StockProvider
	} from '#lib/stock-media.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SectionLoading from '#lib/components/section-loading.svelte';

	interface Props {
		accept?: 'photo' | 'video' | 'both';
		actionLabel?: string;
		compact?: boolean;
		onSelect: (file: File, asset: StockAsset) => void | Promise<void>;
		onSelectStart?: () => void;
		onDragStart?: (event: DragEvent, asset: StockAsset) => void;
		onDragEnd?: () => void;
		services?: StockMediaServices;
	}
	interface StockMediaServices {
		listProviders: typeof listStockProviders;
		search: typeof searchStockMedia;
		resolve: typeof resolveStockAsset;
	}
	type StockOrientation = NonNullable<StockMediaSearchInput['orientation']>;
	type StockSize = NonNullable<StockMediaSearchInput['size']>;
	type StockOrder = NonNullable<StockMediaSearchInput['order']>;
	type StockContentFilter = NonNullable<StockMediaSearchInput['contentFilter']>;
	type StockMediaSubtype = NonNullable<StockMediaSearchInput['mediaSubtype']>;

	let {
		accept = 'both',
		actionLabel = m.stock_media_use(),
		compact = false,
		onSelect,
		onSelectStart,
		onDragStart,
		onDragEnd,
		services = {
			listProviders: listStockProviders,
			search: searchStockMedia,
			resolve: resolveStockAsset
		}
	}: Props = $props();
	let providers = $state.raw<StockProvider[]>([]);
	let provider = $state('');
	let kind = $state<'photo' | 'video'>('photo');
	let query = $state('');
	let results = $state.raw<StockAsset[]>([]);
	let loading = $state(true);
	let searching = $state(false);
	let selecting = $state('');
	let previewing = $state('');
	let previewVideo = $state.raw<HTMLVideoElement>();
	let error = $state('');
	let searched = $state(false);
	let filtersOpen = $state(false);
	let orientation = $state<StockOrientation | ''>('');
	let size = $state<StockSize | ''>('');
	let color = $state('');
	let locale = $state('');
	let order = $state<StockOrder | ''>('');
	let contentFilter = $state<StockContentFilter | ''>('');
	let collections = $state('');
	let category = $state('');
	let mediaSubtype = $state<StockMediaSubtype | ''>('');
	let editorsChoice = $state(false);
	let minWidth = $state('');
	let minHeight = $state('');
	let page = $state(1);
	let hasMore = $state(false);
	let total = $state(0);

	onMount(() => {
		void initialize();
	});

	const lifetime = new AbortController();
	onDestroy(() => {
		lifetime.abort();
		closePreview();
	});

	function closePreview(): void {
		previewVideo?.pause();
		previewing = '';
	}

	function togglePreview(asset: StockAsset): void {
		const key = `${asset.provider}:${asset.external_id}`;
		const closing = previewing === key;
		closePreview();
		if (!closing) previewing = key;
	}

	function handlePreviewKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !previewing) return;
		event.preventDefault();
		event.stopPropagation();
		closePreview();
		if (event.currentTarget instanceof HTMLElement) {
			event.currentTarget
				.closest('article')
				?.querySelector<HTMLButtonElement>('[data-stock-preview-toggle]')
				?.focus();
		}
	}

	const currentProvider = $derived(providers.find((item) => item.key === provider));
	const availableFilters = $derived(
		new Set(
			kind === 'photo'
				? (currentProvider?.photo_filters ?? [])
				: (currentProvider?.video_filters ?? [])
		)
	);
	const providerOptions = $derived(
		providers
			.filter((item) => (kind === 'photo' ? item.photos : item.videos))
			.map((item) => ({ value: item.key, label: providerLabel(item) }))
	);
	const kindOptions = $derived(
		stockMediaKindsForProviders(providers, accept).map((value) => ({
			value,
			label: value === 'photo' ? m.stock_media_photos() : m.common_videos()
		}))
	);
	const orientationOptions = $derived([
		{ value: '', label: m.stock_filter_any_orientation() },
		{ value: 'landscape', label: m.common_landscape() },
		{ value: 'portrait', label: m.common_portrait() },
		...(provider !== 'pixabay' ? [{ value: 'square', label: m.media_square() }] : [])
	]);
	const selectingAsset = $derived(results.find((asset) => asset.external_id === selecting) ?? null);
	const emptyMessage = $derived(
		accept === 'photo' ? m.image_editor_stock_empty() : m.stock_media_empty()
	);
	const activeFilterCount = $derived.by(() => {
		const values = [
			orientation,
			size,
			color,
			locale,
			order,
			contentFilter,
			collections.trim(),
			category,
			mediaSubtype,
			minWidth,
			minHeight
		];
		return values.filter(Boolean).length + (editorsChoice ? 1 : 0);
	});

	async function initialize(): Promise<void> {
		loading = true;
		error = '';
		try {
			providers = await services.listProviders();
			kind = stockMediaKindsForProviders(providers, accept)[0] ?? 'photo';
			provider = providers.find((item) => supportsKind(item, kind))?.key ?? '';
		} catch (cause) {
			error = toUserMessage(cause, m.stock_media_unavailable());
		} finally {
			loading = false;
		}
	}

	function retry(): void {
		if (providers.length === 0) {
			void initialize();
			return;
		}
		void search(results.length === 0);
	}

	function supportsKind(item: StockProvider, requestedKind: 'photo' | 'video'): boolean {
		return requestedKind === 'photo' ? item.photos : item.videos;
	}

	function providerLabel(item: StockProvider): string {
		if (item.photos && item.videos) return m.stock_provider_photos_videos({ provider: item.name });
		if (item.videos) return m.stock_provider_videos_only({ provider: item.name });
		return m.stock_provider_photos_only({ provider: item.name });
	}

	function changeProvider(value: string): void {
		provider = value;
		resetFilters();
	}

	function changeKind(value: string): void {
		kind = value === 'video' ? 'video' : 'photo';
		if (!currentProvider || !supportsKind(currentProvider, kind)) {
			provider = providers.find((item) => supportsKind(item, kind))?.key ?? '';
		}
		resetFilters();
	}

	const criteria = $derived<StockMediaSearchInput>({
		provider,
		query: query.trim(),
		kind,
		orientation: filterValue('orientation', orientation),
		size: filterValue('size', size),
		color: filterValue('color', color),
		locale: filterValue('locale', locale),
		order: filterValue('order', order),
		contentFilter: filterValue('content_filter', contentFilter),
		collections: filterValue('collections', collections.trim()),
		category: filterValue('category', category),
		mediaSubtype: filterValue('media_subtype', mediaSubtype),
		editorsChoice: availableFilters.has('editors_choice') ? editorsChoice : undefined,
		minWidth: availableFilters.has('min_dimensions') ? positiveNumber(minWidth) : undefined,
		minHeight: availableFilters.has('min_dimensions') ? positiveNumber(minHeight) : undefined
	});

	$effect(() => {
		if (!criteria.provider) return;
		untrack(closePreview);
		results = [];
		searching = false;
		searched = false;
		error = '';
	});

	async function search(reset = true): Promise<void> {
		if (!query.trim() || !provider || searching) return;
		closePreview();
		searching = true;
		error = '';
		const input = criteria;
		const requestedPage = reset ? 1 : page + 1;
		try {
			const response = await services.search({ ...input, page: requestedPage });
			if (criteria !== input) return;
			searched = true;
			results = reset ? (response.items ?? []) : [...results, ...(response.items ?? [])];
			page = response.page;
			hasMore = response.has_more;
			total = response.total;
		} catch (cause) {
			if (criteria !== input) return;
			error = toUserMessage(cause, m.stock_media_search_failed());
		} finally {
			if (criteria === input) searching = false;
		}
	}

	function filterValue<Value extends string>(filter: string, value: Value | ''): Value | undefined {
		return availableFilters.has(filter) && value ? value : undefined;
	}

	function positiveNumber(value: string): number | undefined {
		const parsed = Number(value);
		return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
	}

	function resetFilters(): void {
		orientation = '';
		size = '';
		color = '';
		locale = '';
		order = '';
		contentFilter = '';
		collections = '';
		category = '';
		mediaSubtype = '';
		editorsChoice = false;
		minWidth = '';
		minHeight = '';
	}

	async function selectAsset(asset: StockAsset): Promise<void> {
		if (selecting) return;
		selecting = asset.external_id;
		error = '';
		try {
			onSelectStart?.();
			const resolved = await services.resolve(asset.provider, asset.external_id);
			if (lifetime.signal.aborted) return;
			const file = await downloadStockAsset(asset, resolved, (url, init) =>
				fetch(url, { ...init, signal: lifetime.signal })
			);
			if (lifetime.signal.aborted) return;
			await onSelect(file, asset);
		} catch (cause) {
			if (lifetime.signal.aborted) return;
			error =
				cause instanceof StockMediaDownloadError && cause.code === 'photo-too-large'
					? m.stock_media_photo_too_large()
					: cause instanceof StockMediaDownloadError && cause.code === 'video-too-large'
						? m.stock_media_video_too_large()
						: toUserMessage(cause, m.stock_media_download_failed());
		} finally {
			selecting = '';
		}
	}

	function colorOptions(): Array<{ value: string; label: string }> {
		const shared = ['red', 'orange', 'yellow', 'green', 'blue', 'black', 'white'];
		const values =
			provider === 'unsplash'
				? ['black_and_white', ...shared, 'purple', 'magenta', 'teal']
				: provider === 'pixabay'
					? ['grayscale', 'transparent', ...shared, 'turquoise', 'lilac', 'pink', 'gray', 'brown']
					: [...shared, 'turquoise', 'violet', 'pink', 'brown', 'gray'];
		return [
			{ value: '', label: m.stock_filter_any_color() },
			...values.map((value) => ({ value, label: value.replaceAll('_', ' ') }))
		];
	}
</script>

<div class={compact ? 'space-y-3' : 'space-y-4'}>
	{#if !compact}
		<div>
			<h2 class="text-base font-semibold">
				{m.common_search_stock_media()}
			</h2>
		</div>
	{/if}

	{#if error}
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={retry}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{/if}
	{#if selectingAsset}
		<p
			class="flex items-center gap-2 text-sm wrap-anywhere text-muted-foreground"
			role="status"
			aria-live="polite"
		>
			<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
			{m.stock_media_downloading({
				title: selectingAsset.title || selectingAsset.kind
			})}
		</p>
	{/if}

	{#if loading}
		<SectionLoading rows={2} height="h-24" />
	{:else if kindOptions.length === 0}
		{#if !error}
			<EmptyState
				themeIconRole="image"
				title={m.stock_media_unavailable()}
				description={m.video_editor_stock_not_configured()}
				size="sm"
			/>
		{/if}
	{:else}
		<form
			class="space-y-3"
			onsubmit={(event) => {
				event.preventDefault();
				void search();
			}}
		>
			<div
				class={compact ? 'grid gap-2' : 'grid gap-2 sm:grid-cols-[minmax(0,1fr)_13rem_9rem_auto]'}
			>
				<div class="relative">
					<ThemeIcon
						role="search"
						class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
					/>
					<Input
						bind:value={query}
						class="ps-9"
						placeholder={m.stock_media_query_placeholder()}
						aria-label={m.common_search_stock_media()}
					/>
				</div>
				<AppSelect
					value={provider}
					onValueChange={changeProvider}
					options={providerOptions}
					ariaLabel={m.common_provider()}
				/>
				{#if kindOptions.length > 1}
					<AppSelect
						value={kind}
						onValueChange={changeKind}
						options={kindOptions}
						ariaLabel={m.media_type()}
					/>
				{/if}
				<Button type="submit" disabled={!query.trim() || !provider || searching}>
					{#if searching}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="search" class="size-4" />
					{/if}
					{m.common_search()}
				</Button>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					onclick={() => (filtersOpen = !filtersOpen)}
				>
					<ThemeIcon role="controls" />
					{m.common_filters()}
					{#if activeFilterCount > 0}<span class="font-mono text-xs">{activeFilterCount}</span>{/if}
					<ThemeIcon
						role="chevron-down"
						class={filtersOpen ? 'rotate-180 transition-transform' : 'transition-transform'}
					/>
				</Button>
				{#if currentProvider}
					<span class="text-xs text-muted-foreground">
						{kind === 'photo'
							? m.stock_provider_searching_photos({
									provider: currentProvider.name
								})
							: m.stock_provider_searching_videos({
									provider: currentProvider.name
								})}
					</span>
				{/if}
				{#if activeFilterCount > 0}
					<Button type="button" variant="ghost" size="sm" onclick={resetFilters}>
						{m.common_clear_filters()}
					</Button>
				{/if}
			</div>

			{#if filtersOpen}
				<div class="grid gap-3 rounded-xl border bg-muted/15 p-3 sm:grid-cols-2 lg:grid-cols-3">
					{#if availableFilters.has('orientation')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.common_orientation()}</span>
							<AppSelect bind:value={orientation} options={orientationOptions} class="w-full" />
						</label>
					{/if}
					{#if availableFilters.has('size')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.stock_filter_minimum_size()}</span>
							<AppSelect
								bind:value={size}
								options={[
									{ value: '', label: m.stock_filter_any_size() },
									{ value: 'small', label: m.templates_small() },
									{ value: 'medium', label: m.stock_filter_medium() },
									{ value: 'large', label: m.templates_large() }
								]}
								class="w-full"
							/>
						</label>
					{/if}
					{#if availableFilters.has('color')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.video_editor_marker_color()}</span>
							<AppSelect bind:value={color} options={colorOptions()} class="w-full capitalize" />
						</label>
					{/if}
					{#if availableFilters.has('order')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.common_order()}</span>
							<AppSelect
								bind:value={order}
								options={[
									{ value: '', label: m.stock_filter_provider_default() },
									...(provider === 'unsplash'
										? [{ value: 'relevant', label: m.stock_filter_relevant() }]
										: [{ value: 'popular', label: m.stock_filter_popular() }]),
									{ value: 'latest', label: m.common_newest() }
								]}
								class="w-full"
							/>
						</label>
					{/if}
					{#if availableFilters.has('media_subtype')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.stock_filter_image_type()}</span>
							<AppSelect
								bind:value={mediaSubtype}
								options={[
									{ value: '', label: m.stock_filter_all_images() },
									{ value: 'photo', label: m.stock_media_photos() },
									{
										value: 'illustration',
										label: m.stock_filter_illustrations()
									},
									{ value: 'vector', label: m.stock_filter_vectors() }
								]}
								class="w-full"
							/>
						</label>
					{/if}
					{#if availableFilters.has('category')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.common_category()}</span>
							<AppSelect
								bind:value={category}
								options={[
									{ value: '', label: m.stock_filter_any_category() },
									...[
										'backgrounds',
										'business',
										'computer',
										'education',
										'fashion',
										'food',
										'health',
										'industry',
										'music',
										'nature',
										'people',
										'places',
										'science',
										'sports',
										'transportation',
										'travel'
									].map((value) => ({ value, label: value }))
								]}
								class="w-full capitalize"
							/>
						</label>
					{/if}
					{#if availableFilters.has('locale')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.stock_filter_language()}</span>
							<AppSelect
								bind:value={locale}
								options={[
									{ value: '', label: m.stock_filter_provider_default() },
									{
										value: provider === 'pexels' ? 'en-US' : 'en',
										label: 'English'
									},
									{
										value: provider === 'pexels' ? 'pt-BR' : 'pt',
										label: 'Português'
									},
									{
										value: provider === 'pexels' ? 'es-ES' : 'es',
										label: 'Español'
									},
									{
										value: provider === 'pexels' ? 'fr-FR' : 'fr',
										label: 'Français'
									},
									{
										value: provider === 'pexels' ? 'de-DE' : 'de',
										label: 'Deutsch'
									}
								]}
								class="w-full"
							/>
						</label>
					{/if}
					{#if availableFilters.has('content_filter')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.stock_filter_content_safety()}</span>
							<AppSelect
								bind:value={contentFilter}
								options={[
									{ value: '', label: m.stock_filter_standard() },
									{ value: 'high', label: m.stock_filter_strict() }
								]}
								class="w-full"
							/>
						</label>
					{/if}
					{#if availableFilters.has('collections')}
						<label class="grid gap-1 text-xs text-muted-foreground">
							<span>{m.stock_filter_collection_ids()}</span>
							<Input
								bind:value={collections}
								placeholder={m.stock_filter_collection_placeholder()}
							/>
						</label>
					{/if}
					{#if availableFilters.has('min_dimensions')}
						<div class="grid grid-cols-2 gap-2">
							<label class="grid gap-1 text-xs text-muted-foreground">
								<span>{m.stock_filter_min_width()}</span>
								<Input type="number" min="0" max="20000" step="100" bind:value={minWidth} />
							</label>
							<label class="grid gap-1 text-xs text-muted-foreground">
								<span>{m.stock_filter_min_height()}</span>
								<Input type="number" min="0" max="20000" step="100" bind:value={minHeight} />
							</label>
						</div>
					{/if}
					{#if availableFilters.has('editors_choice')}
						<label class="flex min-h-10 items-center gap-2 self-end rounded-lg border px-3 text-sm">
							<Checkbox bind:checked={editorsChoice} />
							<span>{m.stock_filter_editors_choice()}</span>
						</label>
					{/if}
				</div>
			{/if}
		</form>

		{#if results.length > 0}
			<div class="flex items-center justify-between gap-3">
				<p class="text-sm text-muted-foreground">
					{total > 0
						? m.posts_results_count({ shown: results.length, total })
						: m.stock_results_shown({ count: results.length })}
				</p>
			</div>
			<div
				class={compact
					? 'grid grid-cols-2 gap-2'
					: 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4'}
			>
				{#each results as asset (`${asset.provider}:${asset.external_id}`)}
					<article
						class="group min-w-0 cursor-grab overflow-hidden rounded-xl border bg-card active:cursor-grabbing"
						draggable={onDragStart !== undefined && !selecting}
						ondragstart={onDragStart ? (event) => onDragStart(event, asset) : undefined}
						ondragend={onDragEnd}
					>
						<div class="relative aspect-[4/3] overflow-hidden bg-muted">
							{#if previewing === `${asset.provider}:${asset.external_id}` && asset.preview_url}
								<video
									bind:this={previewVideo}
									src={asset.preview_url}
									aria-label={asset.title || asset.kind}
									class="size-full object-contain"
									controls
									muted
									onkeydown={handlePreviewKeydown}
									playsinline
									preload="metadata"
								></video>
							{:else if asset.thumbnail_url}
								<img
									src={asset.thumbnail_url}
									alt={asset.title}
									class="size-full object-cover motion-safe:transition-transform motion-safe:group-hover:scale-[1.02]"
									loading="lazy"
									referrerpolicy="no-referrer"
								/>
							{:else}
								<div class="flex size-full items-center justify-center">
									<ProtectedIcon icon="media-image" class="size-5 text-muted-foreground" />
								</div>
							{/if}
							{#if asset.kind === 'video' && previewing !== `${asset.provider}:${asset.external_id}`}
								<span
									class="absolute start-2 bottom-2 flex size-7 items-center justify-center rounded-full bg-black/75 text-white"
								>
									<ProtectedIcon icon="media-video" class="size-3.5" />
								</span>
								<span
									class="absolute end-2 bottom-2 rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs text-white"
								>
									{Math.floor((asset.duration_seconds ?? 0) / 60)}:{String(
										(asset.duration_seconds ?? 0) % 60
									).padStart(2, '0')}
								</span>
							{/if}
						</div>
						<div class={compact ? 'space-y-1.5 p-2' : 'space-y-2 p-3'}>
							<p dir="auto" class="truncate text-ui-start text-sm font-medium">
								{asset.title || asset.kind}
							</p>
							<p class="truncate font-mono text-xs text-muted-foreground">
								{asset.width} × {asset.height}
							</p>
							<p class="truncate text-xs text-muted-foreground">
								{#if externalHref(asset.creator_url)}
									<Button
										href={externalHref(asset.creator_url)}
										target="_blank"
										rel="noreferrer"
										variant="link"
										size="xs"
										class="h-auto p-0 text-xs text-muted-foreground"
									>
										{m.stock_media_by({ creator: asset.creator_name })}
									</Button>
								{:else}
									{m.stock_media_by({ creator: asset.creator_name })}
								{/if}
							</p>
							{#if asset.kind === 'video'}
								<div class="flex flex-wrap gap-2">
									{#if asset.preview_url}
										<Button
											data-stock-preview-toggle
											onkeydown={handlePreviewKeydown}
											variant="outline"
											size="sm"
											aria-expanded={previewing === `${asset.provider}:${asset.external_id}`}
											onclick={() => togglePreview(asset)}
										>
											{previewing === `${asset.provider}:${asset.external_id}`
												? m.common_close()
												: m.stock_media_preview()}
										</Button>
									{/if}
									{#if externalHref(asset.source_url)}
										<Button
											href={externalHref(asset.source_url)}
											target="_blank"
											rel="noreferrer"
											variant="link"
											size="sm"
										>
											{m.stock_media_view_source()}
										</Button>
									{/if}
								</div>
							{/if}
							<Button
								variant="outline"
								size="sm"
								multiline
								class="w-full min-w-0 wrap-anywhere"
								disabled={Boolean(selecting)}
								onclick={() => selectAsset(asset)}
							>
								{#if selecting === asset.external_id}
									<ProtectedIcon
										icon="loading"
										class="size-4 animate-spin motion-reduce:animate-none"
									/>
								{/if}
								{selecting === asset.external_id
									? m.stock_media_downloading({
											title: asset.title || asset.kind
										})
									: actionLabel}
							</Button>
						</div>
					</article>
				{/each}
			</div>
			{#if hasMore}
				<div class="flex justify-center pt-1">
					<Button variant="outline" onclick={() => void search(false)} disabled={searching}>
						{#if searching}
							<ProtectedIcon icon="loading" class="animate-spin motion-reduce:animate-none" />
						{/if}
						{m.common_load_more()}
					</Button>
				</div>
			{/if}
		{:else if searching}
			<SectionLoading rows={2} height="h-24" />
		{:else if searched && !error}
			<EmptyState
				themeIconRole="search"
				title={m.video_editor_no_results()}
				variant="muted"
				size="sm"
				headingLevel={3}
			/>
		{:else if !error}
			<EmptyState
				themeIconRole="search"
				title={emptyMessage}
				variant="muted"
				size="sm"
				headingLevel={3}
			/>
		{/if}
	{/if}
</div>
