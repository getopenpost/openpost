<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		imageEditorDesignsQueryOptions,
		screenshotTemplateListOptions,
		videoProjectSummariesQueryOptions
	} from '@openpost/query-catalog';
	import { appBranding } from '$lib/app-branding.svelte';
	import { resolveAppPath } from '$lib/app-path';
	import PageContainer from '$lib/components/page-container.svelte';
	import { formatRelativeTime } from '$lib/format-relative-time';
	import { getAuthenticatedMediaURL } from '$lib/media-url';
	import { m } from '$lib/paraglide/messages';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '$lib/query/image-editor';
	import { screenshotTemplateAPI } from '$lib/query/screenshot-templates';
	import { videoProjectQueryAPI } from '$lib/query/video-projects';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { ThemeIcon } from '$lib/themes/icons';
	import type { ThemeIconRole } from '$lib/themes';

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
		description: string;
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
				kind: m.editor_start_image_title(),
				icon: 'image' as const,
				updatedAt: design.updated_at,
				previewMediaID: design.cover_preview_media_id || undefined
			})),
			...(videos.data ?? [])
				.filter((project) => !project.trashed_at)
				.map((project) => ({
					key: `video:${project.id}`,
					href: resolveAppPath(`/video-editor/${project.id}`),
					title: project.name,
					kind: m.editor_start_video_title(),
					icon: 'video' as const,
					updatedAt: project.updated_at
				})),
			...(screenshots.data?.designs ?? []).map((design) => ({
				key: `template:${design.id}`,
				href: resolveAppPath(`/templates/${design.id}`),
				title: design.title,
				kind: m.templates_title(),
				icon: 'editors' as const,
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
			title: m.editor_start_image_title(),
			description: m.studio_description_image()
		},
		{
			href: '/video-editor',
			icon: 'video',
			title: m.editor_start_video_title(),
			description: m.studio_description_video()
		},
		{
			href: '/video-editor/new?preset=quick-trim',
			icon: 'editors',
			title: m.video_editor_quick_trim_title(),
			description: m.studio_description_quick_trim()
		},
		{
			href: '/record',
			icon: 'camera',
			title: m.record_title(),
			description: m.studio_description_record()
		}
	]);
	const libraryTools = $derived<StudioTool[]>([
		{
			href: '/templates',
			icon: 'layout',
			title: m.templates_title(),
			description: m.studio_description_templates()
		},
		{
			href: '/voice-profiles',
			icon: 'user',
			title: m.ideate_voice_profiles(),
			description: m.studio_description_voice()
		},
		{
			href: '/prompts',
			icon: 'idea',
			title: m.sidebar_prompts(),
			description: m.studio_description_prompts()
		},
		{
			href: '/settings?tab=brand',
			icon: 'appearance',
			title: m.brand_kit_title(),
			description: m.studio_description_brand()
		}
	]);
</script>

<svelte:head>
	<title>{m.nav_studio()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet tools(heading: string, items: StudioTool[])}
	<section class="space-y-3">
		<h2 class="text-sm font-semibold">{heading}</h2>
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
			{#each items as tool (tool.href)}
				<li>
					<a
						href={resolveAppPath(tool.href)}
						class="flex h-full min-h-16 items-start gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					>
						<ThemeIcon role={tool.icon} class="mt-0.5 size-5 shrink-0 text-muted-foreground" />
						<span class="min-w-0">
							<span class="block text-sm font-semibold">{tool.title}</span>
							<span class="mt-0.5 block text-sm text-muted-foreground">{tool.description}</span>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/snippet}

<PageContainer title={m.nav_studio()} themeIconRole="editors">
	<div class="space-y-8">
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
									class="flex aspect-[4/3] items-center justify-center overflow-hidden bg-muted"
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
									<span class="mt-0.5 block truncate text-xs text-muted-foreground">
										{item.kind} · {formatRelativeTime(item.updatedAt)}
									</span>
								</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
		{@render tools(m.studio_group_create(), createTools)}
		{@render tools(m.studio_group_library(), libraryTools)}
	</div>
</PageContainer>
