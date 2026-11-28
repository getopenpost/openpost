<!-- Test fixture: the Speech script over the whole timeline, as the Speech panel feeds it. -->
<script lang="ts">
	import {
		timelineDeletedWordGaps,
		timelineTranscript
	} from '../../transcript/timeline-transcript.svelte';
	import SpeechScript from './speech-script.svelte';

	let { onedit }: { onedit: () => void } = $props();

	const words = $derived(timelineTranscript());
	const gaps = $derived(timelineDeletedWordGaps());
</script>

<div style="display: flex; height: 600px; flex-direction: column;">
	<SpeechScript {words} {gaps} {onedit} autoScroll={false} />
</div>
