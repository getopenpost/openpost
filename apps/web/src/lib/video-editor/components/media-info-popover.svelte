<script lang="ts">
	import * as Popover from '@openpost/ui/components/popover';
	import { m } from '#lib/paraglide/messages.js';
	import {
		formatMediaBitrate,
		formatMediaBytes,
		formatMediaDuration,
		formatMediaType
	} from '#lib/video-editor/media/library-view.ts';
	import type { MediaMetadata } from '@openpost/editor-shared/media';

	import { formatHdrColorSummary } from '#lib/video-editor/media/hdr-color-info.ts';
	import { mediaStreams } from '#lib/video-editor/media/stream-catalog.ts';
	import { streamLabel } from '#lib/video-editor/media/stream-label.ts';

	/** Media details, opened from a media card's menu and anchored to that card. */
	let {
		media,
		open = $bindable(false),
		anchor
	}: { media: MediaMetadata; open?: boolean; anchor: HTMLElement | null } = $props();

	const rows = $derived([
		{
			label: m.media_type(),
			value: formatMediaType(media.mimeType) || m.common_none()
		},
		{
			label: m.common_duration(),
			value: media.duration > 0 ? formatMediaDuration(media.duration) : m.common_none()
		},
		{
			label: m.common_dimensions(),
			value:
				media.width > 0 && media.height > 0 ? `${media.width} × ${media.height}` : m.common_none()
		},
		{
			label: m.video_editor_media_info_frame_rate(),
			value: media.fps > 0 ? `${Math.round(media.fps * 1000) / 1000} fps` : m.common_none()
		},
		{
			label: m.video_editor_media_info_video_codec(),
			value: media.codec || m.common_none()
		},
		...(formatHdrColorSummary(media.color)
			? [
					{
						label: m.image_editor_color(),
						value: formatHdrColorSummary(media.color)!
					}
				]
			: []),
		{
			label: m.video_editor_media_info_audio_codec(),
			value:
				media.audioCodecSupported === false && media.audioCodec
					? `${media.audioCodec} · ${m.video_editor_unsupported_audio_title()}`
					: media.audioCodec || m.common_none()
		},
		{
			label: m.video_editor_media_info_bitrate(),
			value: media.bitrate > 0 ? formatMediaBitrate(media.bitrate) : m.common_none()
		},
		{ label: m.video_editor_media_sort_size(), value: formatMediaBytes(media.fileSize) },
		{
			label: m.video_editor_settings_storage(),
			value:
				media.storageType === 'handle'
					? m.video_editor_media_info_linked()
					: m.video_editor_media_info_copied()
		}
	]);
</script>

<Popover.Root bind:open>
	<Popover.Content
		customAnchor={anchor}
		align="start"
		side="bottom"
		class="video-editor-theme max-h-[min(80vh,32rem)] w-72 max-w-[calc(100vw-1rem)] overflow-y-auto border-border bg-popover p-3 text-popover-foreground"
	>
		<div class="border-b border-border pb-2">
			<p class="text-sm font-medium break-words">{media.fileName}</p>
		</div>
		<dl class="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
			{#each rows as row (row.label)}
				<dt class="text-[var(--video-editor-muted)]">{row.label}</dt>
				<dd class="min-w-0 text-end font-medium break-words">{row.value}</dd>
			{/each}
			{#if media.tags.length > 0}
				<dt class="text-[var(--video-editor-muted)]">{m.common_tags()}</dt>
				<dd class="min-w-0 text-end font-medium break-words">{media.tags.join(', ')}</dd>
			{/if}
			{#await mediaStreams(media) then streams}
				{#if streams.length > 1}
					<dt class="text-[var(--video-editor-muted)]">{m.video_editor_media_info_tracks()}</dt>
					<dd class="min-w-0 text-end font-medium break-words" data-media-streams>
						{#each streams as stream (`${stream.kind}:${stream.index}`)}
							<span class="block">{streamLabel(stream)}</span>
						{/each}
					</dd>
				{/if}
			{/await}
			{#if media.attribution}
				<dt class="text-[var(--video-editor-muted)]">
					{m.media_source()}
				</dt>
				<dd class="min-w-0 text-end font-medium break-words">
					{[media.attribution.author, media.attribution.provider, media.attribution.license]
						.filter(Boolean)
						.join(' · ')}
				</dd>
			{/if}
		</dl>
	</Popover.Content>
</Popover.Root>
