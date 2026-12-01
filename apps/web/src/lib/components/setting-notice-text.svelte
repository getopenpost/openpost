<script lang="ts">
	import { noticeSegments, type SettingNotice } from './compose/setting-rules';

	let { notice }: { notice: SettingNotice } = $props();
</script>

{#each noticeSegments(notice) as segment, index (index)}{#if segment.url}<a
			href={segment.url}
			target="_blank"
			rel="noopener noreferrer"
			class="underline underline-offset-2">{segment.text}</a
		>{:else}{segment.text}{/if}{/each}
