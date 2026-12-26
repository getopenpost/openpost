<script lang="ts">
	import PlatformIcon from '@openpost/web/lib/components/platform-icon.svelte';
	import { getPlatformName } from '@openpost/web/lib/utils.ts';

	const platforms = [
		...['instagram', 'threads', 'facebook', 'whatsapp', 'x', 'bluesky', 'mastodon'],
		...['linkedin', 'tiktok', 'snapchat', 'pinterest', 'googlebusiness', 'discord', 'slack'],
		...['telegram', 'pixelfed', 'peertube', 'lemmy', 'piefed', 'devnull']
	];
</script>

<ul class="grid grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))] gap-x-2 gap-y-6">
	{#each platforms as platform (platform)}
		<li class="grid justify-items-center gap-2 text-center text-xs text-muted-foreground">
			<span class="text-foreground"><PlatformIcon {platform} class="size-6" /></span>
			{getPlatformName(platform)}
		</li>
	{/each}
</ul>
