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
	import SectionHeader from '#lib/components/section-header.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { imageEditorQueryAPI, type WebImageEditorQueryData } from '#lib/query/image-editor.ts';
	import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
	import { videoProjectQueryAPI } from '#lib/query/video-projects.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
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
		icon: ThemeIconRole | 'editor-cut';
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
			icon: 'editor-cut',
			title: m.video_editor_quick_trim_title()
		},
		{
			href: '/record',
			icon: 'camera',
			title: m.record_title()
		}
	]);
	const libraryTools = $derived([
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
	] satisfies StudioTool[]);
</script>

<svelte:head>
	<title>{m.nav_studio()} · {appBranding.profile.display_name}</title>
</svelte:head>

<PageContainer title={m.nav_studio()} themeIconRole="editors">
	<div class="space-y-6 @3xl:space-y-8">
		<section class="space-y-2.5" aria-label={m.common_create()}>
			<SectionHeader title={m.common_create()} />
			<ul class="grid grid-cols-2 gap-2 @3xl:grid-cols-4 @3xl:gap-3">
				{#each createTools as tool (tool.href)}
					<li>
						<a
							href={resolveAppPath(tool.href)}
							class="group flex h-full min-h-13 items-center gap-2 rounded-lg border bg-card p-2.5 hover:border-primary/40 hover:bg-card-hover focus-visible:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-safe:transition-colors @sm:gap-3 @sm:p-3"
						>
							<span
								class="tool flex shrink-0 items-center justify-center text-primary @sm:size-9 @sm:rounded-md @sm:bg-primary/10"
								data-tool={tool.icon}
							>
								{#if tool.icon === 'editor-cut'}
									<ProtectedIcon icon={tool.icon} class="size-5" />
								{:else}
									<ThemeIcon role={tool.icon} class="size-5" />
								{/if}
							</span>
							<span class="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">{tool.title}</span>
							<ThemeIcon
								role="arrow-right"
								class="hidden size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:text-foreground group-focus-visible:text-foreground motion-safe:group-hover:translate-x-0.5 @4xl:block rtl:motion-safe:group-hover:-translate-x-0.5"
							/>
						</a>
					</li>
				{/each}
			</ul>
		</section>

		{#if recent.length > 0}
			<section class="space-y-1" aria-label={m.studio_recent()}>
				<SectionHeader title={m.studio_recent()} />
				<ul class="-mx-2 grid gap-x-3 @xl:grid-cols-2 @4xl:grid-cols-3">
					{#each recent as item (item.key)}
						<li class="min-w-0">
							<a
								href={item.href}
								class="group flex h-full items-center gap-3 rounded-lg p-2 hover:bg-card-hover focus-visible:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-safe:transition-colors"
							>
								<span
									class="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted text-muted-foreground"
								>
									{#if item.previewMediaID}
										<img
											src={getAuthenticatedMediaURL(`/media/${item.previewMediaID}`)}
											alt=""
											class="size-full object-contain"
											loading="lazy"
										/>
									{:else}
										<ThemeIcon role={item.icon} class="size-5" />
									{/if}
								</span>
								<span class="min-w-0">
									<TruncatedText
										text={item.title}
										class="text-sm font-medium group-focus-visible:wrap-anywhere group-focus-visible:whitespace-normal"
									/>
									<span class="block text-xs text-muted-foreground">
										{item.kind} ·
										<time datetime={item.updatedAt}>{formatRelativeTime(item.updatedAt)}</time>
									</span>
								</span>
								<ThemeIcon
									role="chevron-right"
									class="ms-auto size-4 shrink-0 text-muted-foreground group-hover:text-foreground group-focus-visible:text-foreground"
								/>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		<section class="space-y-2.5" aria-label={m.studio_group_library()}>
			<SectionHeader title={m.studio_group_library()} />
			<ul
				class="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border @3xl:grid-cols-4"
			>
				{#each libraryTools as tool (tool.href)}
					<li class="bg-card">
						<a
							href={resolveAppPath(tool.href)}
							class="flex h-full min-h-11 items-center gap-2 px-2.5 py-2.5 text-muted-foreground hover:bg-card-hover hover:text-foreground focus-visible:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset motion-safe:transition-colors @sm:gap-2.5 @sm:px-3"
						>
							<ThemeIcon role={tool.icon} class="size-4 shrink-0" />
							<span class="min-w-0 flex-1 text-sm font-medium wrap-anywhere text-foreground"
								>{tool.title}</span
							>
							<ThemeIcon role="chevron-right" class="hidden size-4 shrink-0 @sm:block" />
						</a>
					</li>
				{/each}
			</ul>
		</section>
	</div>
</PageContainer>

<style>
	/* Each tool does a moment of its own job under the pointer: frame, play, snip, record. */
	.tool {
		position: relative;
	}
	.tool :global(svg) {
		transition: transform 260ms cubic-bezier(0.34, 1.5, 0.64, 1);
	}
	@media (hover: hover) and (prefers-reduced-motion: no-preference) {
		a:hover [data-tool='image'] :global(svg) {
			transform: rotate(-9deg) translateY(-1px);
		}
		a:hover [data-tool='video'] :global(svg) {
			transform: translateX(2px) skewX(-6deg);
		}
		a:hover [data-tool='editor-cut'] :global(svg) {
			animation: snip 420ms cubic-bezier(0.65, 0, 0.35, 1);
		}
		a:hover [data-tool='camera']::after {
			position: absolute;
			inset: 0;
			border-radius: inherit;
			box-shadow: 0 0 0 2px var(--primary);
			content: '';
			animation: ring 620ms cubic-bezier(0.16, 1, 0.3, 1) both;
		}
	}
	@keyframes snip {
		25%,
		75% {
			transform: rotate(-16deg) translateX(1px);
		}
		50% {
			transform: rotate(8deg) translateX(2px);
		}
	}
	@keyframes ring {
		from {
			opacity: 0.8;
			scale: 0.8;
		}
		to {
			opacity: 0;
			scale: 1.35;
		}
	}
</style>
