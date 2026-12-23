<!-- A saved design as it looks now. It renders once it is near the screen. -->
<script lang="ts">
	import type { Attachment } from 'svelte/attachments';
	import type { ScreenshotDesignList } from '@openpost/query-catalog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { designPicture } from './picture';

	let {
		workspaceId,
		design
	}: {
		workspaceId: string;
		design: NonNullable<ScreenshotDesignList['designs']>[number];
	} = $props();
	let url = $state('');
	let failed = $state(false);

	const nearScreen: Attachment = (node) => {
		const [workspace, wanted] = [workspaceId, design];
		let active = true;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				observer.disconnect();
				designPicture(workspace, wanted).then(
					(picture) => {
						if (active) [url, failed] = [picture, false];
					},
					() => {
						if (active) failed = true;
					}
				);
			},
			{ rootMargin: '200px' }
		);
		observer.observe(node);
		return () => {
			active = false;
			observer.disconnect();
		};
	};
</script>

<span class="absolute inset-3 flex items-center justify-center" {@attach nearScreen}>
	{#if url}
		<img src={url} alt="" class="max-h-full max-w-full rounded-sm object-contain shadow-sm" />
	{:else if failed}
		<ThemeIcon role="image" class="size-6 text-muted-foreground" />
	{:else}
		<Skeleton class="size-full rounded-sm" />
	{/if}
</span>
