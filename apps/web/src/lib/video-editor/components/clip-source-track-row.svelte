<!--
	"Source track" for clips of a file with several audio streams: which stream
	the clips play. Rendering, waveforms and transcription read the choice.
-->
<script lang="ts">
	import { SelectRow } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TimelineItem } from '../project/types';
	import { mediaPool } from '../media/pool.svelte';
	import { mediaStreams, type MediaStreamInfo } from '../media/stream-catalog';
	import { streamLabel } from '../media/stream-label';
	import { editorCommands } from '../commands/registry';

	let { items }: { items: TimelineItem[] } = $props();

	const mediaId = $derived.by(() => {
		const ids = new Set(items.map((item) => item.mediaId));
		return ids.size === 1 ? [...ids][0] : undefined;
	});
	let catalog = $state.raw<{ mediaId: string; streams: MediaStreamInfo[] } | null>(null);
	const streams = $derived(catalog && catalog.mediaId === mediaId ? catalog.streams : []);

	$effect(() => {
		const id = mediaId;
		const media = id ? mediaPool.get(id) : undefined;
		if (!id || !media || media.tags.includes('image')) return;
		let current = true;
		void mediaStreams(media)
			.then((found) => {
				if (current)
					catalog = { mediaId: id, streams: found.filter((stream) => stream.kind === 'audio') };
			})
			.catch(() => undefined);
		return () => {
			current = false;
		};
	});

	const primary = $derived(streams.find((stream) => stream.primary)?.index ?? 0);
	const value = $derived.by(() => {
		const chosen = new Set(items.map((item) => item.audioStreamIndex ?? primary));
		return chosen.size === 1 ? String([...chosen][0]) : null;
	});
</script>

{#if streams.length > 1}
	<SelectRow
		label={m.video_editor_source_track()}
		{value}
		defaultValue={String(primary)}
		options={streams.map((stream) => ({ value: String(stream.index), label: streamLabel(stream) }))}
		onchange={(next) =>
			void editorCommands.invoke('clip.sourceTrack', {
				itemIds: items.map((item) => item.id),
				audioStreamIndex: Number(next) === primary ? null : Number(next)
			})}
	/>
{/if}
