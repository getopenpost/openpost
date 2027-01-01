<script lang="ts">
	import { noticeSegments, type SettingNotice } from './compose/setting-rules';
	import { externalHref } from '#lib/leave-app.ts';

	let { notice }: { notice: SettingNotice } = $props();
</script>

{#each noticeSegments(notice) as segment, index (index)}{@const href = externalHref(
		segment.url
	)}{#if href}<a
			{href}
			target="_blank"
			rel="noopener noreferrer"
			class="underline underline-offset-2">{segment.text}</a
		>{:else}{segment.text}{/if}{/each}
