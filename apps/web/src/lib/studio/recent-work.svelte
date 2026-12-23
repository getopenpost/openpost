<!--
	The latest work across editors, on the server and on this device, newest
	first. A workspace with nothing yet gets templates to start from instead.
-->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		imageEditorDesignsQueryOptions,
		screenshotTemplateListOptions,
		videoProjectSummariesQueryOptions
	} from '@openpost/query-catalog';
	import type { Snippet } from 'svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SectionHeader from '#lib/components/section-header.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import type { LocalImageEditorDesign } from '#lib/image-editor/local-persistence.ts';
	import type { ImageEditorDocument } from '#lib/image-editor/types.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import { videoProjectQueryAPI } from '#lib/query/video-projects.ts';
	import { previewScreenshot } from '#lib/screenshot-templates/api.ts';
	import { newDocument, TEMPLATE_IDS } from '#lib/screenshot-templates/document.ts';
	import { readCloudProjectPoster } from '#lib/video-editor/cloud/project-poster-cache.ts';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import { loadDeviceDesigns, loadDeviceVideos, type DeviceVideo } from './device-work';

	let { workspaceId, empty }: { workspaceId: string; empty: Snippet } = $props();

	interface RecentItem {
		key: string;
		href: string;
		title: string;
		kind: string;
		icon: ThemeIconRole;
		updatedAt: number;
		image?: string;
		document?: ImageEditorDocument;
		/** The shape of a design that has no picture yet. */
		shape?: { width: number; height: number };
	}

	const LIMIT = 6;
	const designs = createQuery(() =>
		imageEditorDesignsQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceId, {
			limit: LIMIT
		})
	);
	const videos = createQuery(() =>
		videoProjectSummariesQueryOptions(videoProjectQueryAPI, workspaceId)
	);
	const screenshots = createQuery(() =>
		screenshotTemplateListOptions(screenshotTemplateAPI, workspaceId, 0)
	);

	let deviceDesigns = $state.raw<LocalImageEditorDesign[]>([]);
	let deviceVideos = $state.raw<DeviceVideo[]>([]);
	let deviceReady = $state(false);
	/** Object and preview URLs by item key. */
	let pictures = $state.raw<Record<string, string>>({});

	$effect(() => {
		let active = true;
		let release = () => {};
		const owned: string[] = [];
		// Device storage can be blocked or empty; the list then shows cloud work only.
		const local = loadDeviceDesigns(LIMIT).then(
			(loaded) => {
				if (!active) return loaded.release();
				release = loaded.release;
				deviceDesigns = loaded.designs;
			},
			() => {}
		);
		const folder = loadDeviceVideos(LIMIT).then(
			(loaded) => {
				if (!active) return;
				deviceVideos = loaded;
				const found: Record<string, string> = {};
				for (const { id, poster } of loaded) {
					if (!poster) continue;
					found[`device-video:${id}`] = URL.createObjectURL(poster);
				}
				owned.push(...Object.values(found));
				pictures = { ...pictures, ...found };
			},
			() => {}
		);
		void Promise.all([local, folder]).then(() => {
			if (active) deviceReady = true;
		});
		return () => {
			active = false;
			release();
			for (const url of owned) URL.revokeObjectURL(url);
		};
	});

	const recent = $derived.by<RecentItem[]>(() =>
		[
			...(designs.data?.designs ?? []).map((design) => ({
				key: `design:${design.id}`,
				href: resolveAppPath(`/image-editor/${design.id}`),
				title: design.title,
				kind: m.media_design(),
				icon: 'image' as const,
				updatedAt: Date.parse(design.updated_at),
				image: design.cover_preview_media_id
					? getAuthenticatedMediaURL(`/media/${design.cover_preview_media_id}`)
					: undefined,
				shape: { width: design.width_px, height: design.height_px }
			})),
			...deviceDesigns.map((design) => ({
				key: `device-design:${design.id}`,
				href: resolveAppPath(`/image-editor/${design.id}`),
				title: design.document.title,
				kind: m.common_this_device(),
				icon: 'image' as const,
				updatedAt: Date.parse(design.updated_at),
				document: design.document
			})),
			...(videos.data ?? [])
				.filter((project) => !project.trashed_at && project.schema_family !== 'quick-cut')
				.map((project) => ({
					key: `video:${project.id}`,
					href: resolveAppPath(`/video-editor/${encodeURIComponent(project.id)}?storage=cloud`),
					title: project.name,
					kind: m.common_video(),
					icon: 'video' as const,
					updatedAt: Date.parse(project.updated_at),
					image: pictures[`video:${project.id}`]
				})),
			...deviceVideos.map((project) => ({
				key: `device-video:${project.id}`,
				href: resolveAppPath(`/video-editor/${encodeURIComponent(project.id)}`),
				title: project.name,
				kind: m.common_this_device(),
				icon: 'video' as const,
				updatedAt: project.updatedAt,
				image: pictures[`device-video:${project.id}`]
			})),
			...(screenshots.data?.designs ?? []).map((design) => ({
				key: `template:${design.id}`,
				href: resolveAppPath(`/templates/${design.id}`),
				title: design.title,
				kind: m.common_template(),
				icon: 'layout' as const,
				updatedAt: Date.parse(design.updated_at),
				image: pictures[`template:${design.template_id}`]
			}))
		]
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, LIMIT)
	);
	const pending = $derived(designs.isPending || videos.isPending || screenshots.isPending);
	const failed = $derived(designs.isError || videos.isError || screenshots.isError);

	/** Cloud video posters are kept in this browser; a screenshot draft shows its template. */
	const cloudVideoIds = $derived(
		(videos.data ?? [])
			.filter((project) => !project.trashed_at)
			.slice(0, LIMIT)
			.map((project) => project.id)
			.join(' ')
	);
	$effect(() => {
		const workspace = workspaceId;
		const ids = cloudVideoIds.split(' ').filter(Boolean);
		let active = true;
		const owned: string[] = [];
		void Promise.all(
			ids.map(async (id) => [id, await readCloudProjectPoster(workspace, id)] as const)
		).then((posters) => {
			if (!active) return;
			const found: Record<string, string> = {};
			for (const [id, poster] of posters)
				if (poster) found[`video:${id}`] = URL.createObjectURL(poster);
			owned.push(...Object.values(found));
			pictures = { ...pictures, ...found };
		});
		return () => {
			active = false;
			for (const url of owned) URL.revokeObjectURL(url);
		};
	});
	const draftTemplates = $derived(
		TEMPLATE_IDS.filter((id) =>
			screenshots.data?.designs?.slice(0, LIMIT).some((design) => design.template_id === id)
		).join(' ')
	);
	$effect(() => {
		const workspace = workspaceId;
		const controller = new AbortController();
		for (const id of TEMPLATE_IDS) {
			if (!draftTemplates.split(' ').includes(id)) continue;
			previewScreenshot(workspace, newDocument(id), 1, controller.signal)
				.then((image) => (pictures = { ...pictures, [`template:${id}`]: image.url }))
				.catch(() => {});
		}
		return () => controller.abort();
	});
</script>

{#if recent.length > 0 || pending || !deviceReady}
	<section class="space-y-3" aria-label={m.studio_recent()}>
		<SectionHeader title={m.studio_recent()} />
		<ul class="studio-row">
			{#if recent.length === 0}
				{#each { length: 4 }, index (index)}
					<li aria-hidden="true">
						<Skeleton class="aspect-4/3 rounded-lg" />
						<Skeleton class="mt-2.5 h-4 w-2/3" />
					</li>
				{/each}
			{/if}
			{#each recent as item (item.key)}
				<li class="min-w-0">
					<a
						href={item.href}
						class="group block rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
					>
						<span
							class="relative flex aspect-4/3 items-center justify-center overflow-hidden rounded-lg bg-muted text-muted-foreground after:absolute after:inset-0 after:rounded-[inherit] after:ring-1 after:ring-foreground/8 after:transition-shadow after:ring-inset group-hover:after:ring-foreground/25"
							aria-hidden="true"
						>
							{#if item.image}
								<img
									src={item.image}
									alt=""
									class={[
										'size-full',
										item.icon === 'video' ? 'object-cover' : 'object-contain p-2'
									]}
									loading="lazy"
								/>
							{:else if item.document}
								{#await import('#lib/image-editor/components/template-preview.svelte') then { default: TemplatePreview }}
									<TemplatePreview document={item.document} label={item.title} compact cached />
								{/await}
							{:else if item.shape}
								<span
									class="rounded-xs border border-foreground/25 bg-background"
									style:aspect-ratio={`${item.shape.width}/${item.shape.height}`}
									style:height={item.shape.height > item.shape.width ? '70%' : undefined}
									style:width={item.shape.height > item.shape.width ? undefined : '55%'}
								></span>
							{:else}
								<ThemeIcon role={item.icon} class="size-6" />
							{/if}
						</span>
						<span class="mt-2 block min-w-0">
							<TruncatedText text={item.title} class="text-sm font-medium" />
							<span class="block truncate text-xs text-muted-foreground">
								{item.kind} ·
								<time datetime={new Date(item.updatedAt).toISOString()}
									>{formatRelativeTime(item.updatedAt)}</time
								>
							</span>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{:else if !failed}
	{@render empty()}
{/if}
