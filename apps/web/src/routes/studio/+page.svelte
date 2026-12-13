<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		imageEditorDesignsQueryOptions,
		screenshotTemplateListOptions,
		videoProjectSummariesQueryOptions
	} from '@openpost/query-catalog';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import PageContainer from '#lib/components/page-container.svelte';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import { videoProjectQueryAPI } from '#lib/query/video-projects.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';

	type StudioTool = {
		href:
			| '/image-editor'
			| '/video-editor'
			| '/video-editor/new?preset=quick-trim'
			| '/record'
			| '/templates'
			| '/voice-profiles'
			| '/prompts'
			| '/settings?tab=brand';
		icon: ThemeIconRole;
		title: string;
	};

	interface RecentItem {
		key: string;
		href: string;
		title: string;
		kind: string;
		icon: ThemeIconRole;
		updatedAt: string;
		previewMediaID?: string;
	}

	const RECENT_LIMIT = 6;
	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const designs = createQuery(() =>
		imageEditorDesignsQueryOptions<WebImageEditorQueryData>(imageEditorQueryAPI, workspaceID, {
			limit: RECENT_LIMIT
		})
	);
	const videos = createQuery(() =>
		videoProjectSummariesQueryOptions(videoProjectQueryAPI, workspaceID)
	);
	const screenshots = createQuery(() =>
		screenshotTemplateListOptions(screenshotTemplateAPI, workspaceID, 0)
	);

	/** The latest work across editors, newest first. */
	const recent = $derived.by<RecentItem[]>(() => {
		const items: RecentItem[] = [
			...(designs.data?.designs ?? []).map((design) => ({
				key: `design:${design.id}`,
				href: resolveAppPath(`/image-editor/${design.id}`),
				title: design.title,
				kind: m.media_design(),
				icon: 'image' as const,
				updatedAt: design.updated_at,
				previewMediaID: design.cover_preview_media_id || undefined
			})),
			...(videos.data ?? [])
				.filter((project) => !project.trashed_at)
				.map((project) => ({
					key: `video:${project.id}`,
					// Video summaries come from the server, so these are cloud projects.
					href: resolveAppPath(`/video-editor/${encodeURIComponent(project.id)}?storage=cloud`),
					title: project.name,
					kind: m.common_video(),
					icon: 'video' as const,
					updatedAt: project.updated_at
				})),
			...(screenshots.data?.designs ?? []).map((design) => ({
				key: `template:${design.id}`,
				href: resolveAppPath(`/templates/${design.id}`),
				title: design.title,
				kind: m.common_template(),
				icon: 'layout' as const,
				updatedAt: design.updated_at
			}))
		];
		return items
			.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
			.slice(0, RECENT_LIMIT);
	});

	const createTools = $derived<StudioTool[]>([
		{
			href: '/image-editor',
			icon: 'image',
			title: m.editor_start_image_title()
		},
		{
			href: '/video-editor',
			icon: 'video',
			title: m.editor_start_video_title()
		},
		{
			href: '/video-editor/new?preset=quick-trim',
			icon: 'editors',
			title: m.video_editor_quick_trim_title()
		},
		{
			href: '/record',
			icon: 'camera',
			title: m.record_title()
		}
	]);
	const libraryTools = $derived<StudioTool[]>([
		{
			href: '/templates',
			icon: 'layout',
			title: m.common_templates()
		},
		{
			href: '/voice-profiles',
			icon: 'user',
			title: m.ideate_voice_profiles()
		},
		{
			href: '/prompts',
			icon: 'idea',
			title: m.sidebar_prompts()
		},
		{
			href: '/settings?tab=brand',
			icon: 'appearance',
			title: m.brand_kit_title()
		}
	]);
</script>

<svelte:head>
	<title>{m.nav_studio()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet createSection()}
	<section class="space-y-3" aria-labelledby="studio-create">
		<h2 id="studio-create" class="text-sm font-semibold">{m.common_create()}</h2>
		<ul class="grid grid-cols-2 gap-3 lg:grid-cols-4">
			{#each createTools as tool (tool.href)}
				<li>
					<a
						href={resolveAppPath(tool.href)}
						class="group flex h-full min-h-24 flex-col justify-between gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					>
						<span class="flex size-9 items-center justify-center rounded-md bg-muted">
							<ThemeIcon role={tool.icon} class="size-5 text-foreground" />
						</span>
						<span class="flex items-center justify-between gap-2">
							<span class="min-w-0 truncate text-sm font-semibold">{tool.title}</span>
							<ThemeIcon
								role="arrow-right"
								class="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
							/>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/snippet}

{#snippet librarySection()}
	<section class="space-y-3" aria-labelledby="studio-library">
		<h2 id="studio-library" class="text-sm font-semibold">{m.studio_group_library()}</h2>
		<ul class="grid overflow-hidden rounded-lg border bg-card sm:grid-cols-2 lg:grid-cols-4">
			{#each libraryTools as tool (tool.href)}
				<li class="border-b last:border-b-0 sm:border-b-0">
					<a
						href={resolveAppPath(tool.href)}
						class="flex min-h-11 items-center gap-2.5 px-3 py-2.5 text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
					>
						<ThemeIcon role={tool.icon} class="size-4 shrink-0" />
						<span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
							>{tool.title}</span
						>
						<ThemeIcon role="chevron-right" class="size-4 shrink-0" />
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/snippet}

<PageContainer title={m.nav_studio()} themeIconRole="editors">
	<div class="space-y-8">
		{@render createSection()}
		{#if recent.length > 0}
			<section class="space-y-3" aria-labelledby="studio-recent">
				<h2 id="studio-recent" class="text-sm font-semibold">{m.studio_recent()}</h2>
				<ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
					{#each recent as item (item.key)}
						<li>
							<a
								href={item.href}
								class="group block overflow-hidden rounded-lg border bg-card transition-colors hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
							>
								<span
									class="flex aspect-[4/3] items-center justify-center overflow-hidden border-b bg-muted"
								>
									{#if item.previewMediaID}
										<img
											src={getAuthenticatedMediaURL(`/media/${item.previewMediaID}`)}
											alt=""
											class="size-full object-contain p-1.5"
											loading="lazy"
										/>
									{:else}
										<ThemeIcon role={item.icon} class="size-6 text-muted-foreground" />
									{/if}
								</span>
								<span class="block p-2.5">
									<span class="block truncate text-sm font-medium" dir="auto">{item.title}</span>
									<span class="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
										<ThemeIcon role={item.icon} class="size-3.5 shrink-0" />
										<span class="truncate">{item.kind} · {formatRelativeTime(item.updatedAt)}</span>
									</span>
								</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		{@render librarySection()}
	</div>
</PageContainer>
