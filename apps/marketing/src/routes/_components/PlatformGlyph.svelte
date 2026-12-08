<script lang="ts">
	import youtube from '../../../../../assets/logos/youtube-glyph.svg?raw';
	import PlatformIcon from '#lib/components/platform-icon.svelte';

	// The app's icon set leaves YouTube to its official mark. Public pages draw it like its neighbours.
	let { platform, class: className = '' }: { platform: string; class?: string } = $props();
	const youtubeSvg = $derived(
		youtube.replace('<svg role="img" ', `<svg aria-hidden="true" class="${className}" `)
	);
</script>

{#if platform === 'youtube'}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html youtubeSvg}
{:else}
	<PlatformIcon {platform} class={className} />
{/if}
