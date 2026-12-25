<!-- Which camera a shot of a camera group shows. Every camera is one click away. -->
<script lang="ts">
	import { SegmentedRow, SelectRow } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { targetsLocked } from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { groupOf } from '#lib/video-editor/multicam/multicam-actions.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';

	let { item }: { item: TimelineItem } = $props();

	const cameras = $derived(groupOf(item)?.angles.filter((angle) => angle.picture) ?? []);
	const options = $derived(cameras.map(({ id, name }) => ({ value: id, label: name })));
	const row = $derived({
		label: m.common_camera(),
		value: item.multicam?.angleId ?? null,
		options,
		disabled: targetsLocked([item]),
		onchange: (angle: string) =>
			void editorCommands.invoke('multicam.switch', { itemId: item.id, angle })
	});
</script>

{#if options.length > 1}
	<div class="border-b border-[var(--video-editor-border)] px-2.5 py-1.5" data-inspector-camera>
		{#if options.length > 3}<SelectRow {...row} />{:else}<SegmentedRow {...row} />{/if}
	</div>
{/if}
