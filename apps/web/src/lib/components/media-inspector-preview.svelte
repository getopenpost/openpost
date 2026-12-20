<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import MediaTagPicker from '#lib/components/media-tag-picker.svelte';
	import GridAltEditor from '#lib/components/grid-alt-editor.svelte';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import type { MediaTag } from '#lib/media-tags.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		formatSize,
		formatVideoDuration,
		isAudio,
		isImage,
		isVideo,
		mediaSourceLabel,
		type MediaItem
	} from '#lib/media-presentation.ts';

	interface Props {
		media: MediaItem;
		tags: MediaTag[];
		canEdit: boolean;
		altText?: string;
		formatDate: (dateStr: string) => string;
		onToggleTag: (
			mediaID: string,
			tagID: string,
			selected: boolean
		) => void | Promise<boolean | void>;
		onCreateTag: (mediaID: string, name: string) => void | Promise<boolean | void>;
		onSaveAlt: (media: MediaItem, altText: string) => Promise<boolean>;
		onRetryAnalysis: (media: MediaItem) => void;
	}

	let {
		media,
		tags,
		canEdit,
		altText = $bindable(''),
		formatDate,
		onToggleTag,
		onCreateTag,
		onSaveAlt,
		onRetryAnalysis
	}: Props = $props();

	// FFmpeg reports MP4 and QuickTime through one demuxer family ("mov,mp4,...")
	// and records its first name. Prefer the uploaded type's own name.
	function displayContainer(container: string | null | undefined, mimeType: string) {
		if (!container) return '';
		const subtype = mimeType.split('/')[1]?.toLowerCase();
		if (container === 'mov' && subtype === 'mp4') return 'mp4';
		return container;
	}
</script>

<div class="grid grid-cols-1 items-start gap-6 py-2 md:grid-cols-[18rem_minmax(0,1fr)]">
	<figure
		class="overflow-hidden rounded-xl bg-muted/20 ring-1 ring-foreground/10 md:sticky md:top-0"
	>
		{#if isImage(media.mime_type)}
			<MediaThumbnail
				item={media}
				still={media.url}
				fallbackAlt={media.original_filename}
				class="max-h-[45dvh] w-full object-contain md:aspect-[4/3] md:max-h-none"
			/>
		{:else if isVideo(media.mime_type)}
			<video
				src={getAuthenticatedMediaURL(media.url)}
				class="aspect-[4/3] size-full object-contain"
				controls
				muted
				playsinline
			></video>
		{:else if isAudio(media.mime_type)}
			<div class="flex aspect-[4/3] flex-col items-center justify-center gap-4 p-5">
				<ProtectedIcon icon="media-audio" class="size-12 text-muted-foreground" />
				<audio src={getAuthenticatedMediaURL(media.url)} class="w-full" controls></audio>
			</div>
		{/if}
		<figcaption class="border-t px-3 py-2 text-xs text-muted-foreground">
			<bdi dir="ltr">{media.width || '-'} × {media.height || '-'}</bdi> ·
			<bdi>{formatSize(media.size)}</bdi>
		</figcaption>
	</figure>
	<div class="min-w-0 space-y-5">
		<dl
			class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-x-4 gap-y-3 text-sm wrap-anywhere sm:grid-cols-2 sm:gap-x-6"
		>
			<div>
				<dt class="text-xs text-muted-foreground">{m.media_type()}</dt>
				<dd class="mt-0.5 break-words">{media.mime_type}</dd>
			</div>
			<div>
				<dt class="text-xs text-muted-foreground">{m.media_source()}</dt>
				<dd class="mt-0.5">{mediaSourceLabel(media.source)}</dd>
			</div>
			<div>
				<dt class="text-xs text-muted-foreground">{m.media_created()}</dt>
				<dd class="mt-0.5">{formatDate(media.created_at)}</dd>
			</div>
			{#if media.design_document_id}
				<div>
					<dt class="text-xs text-muted-foreground">{m.media_design()}</dt>
					<dd class="mt-0.5">
						<a
							href={resolve(`/image-editor/${media.design_document_id}` as '/')}
							class="font-medium text-primary hover:underline"
						>
							{m.media_open_design()}
						</a>
					</dd>
				</div>
			{/if}
			{#if media.parent_media_id}
				<div class="sm:col-span-2">
					<dt class="text-xs text-muted-foreground">{m.media_original()}</dt>
					<dd class="mt-0.5 font-mono text-xs break-all">
						{media.parent_media_id}
					</dd>
				</div>
			{/if}
			{#if isVideo(media.mime_type)}
				<div>
					<dt class="text-xs text-muted-foreground">{m.common_duration()}</dt>
					<dd class="mt-0.5">{formatVideoDuration(media.duration_ms)}</dd>
				</div>
				<div>
					<dt class="text-xs text-muted-foreground">{m.media_video_format()}</dt>
					<dd class="mt-0.5">
						{[
							displayContainer(media.container_format, media.mime_type),
							media.video_codec,
							media.audio_codec
						]
							.filter(Boolean)
							.join(' · ') || '—'}
					</dd>
				</div>
				{#if media.processing_status === 'failed' || media.analysis_status === 'failed'}
					<div class="sm:col-span-2">
						<InlineNotice
							tone="error"
							message={media.analysis_error || m.media_video_processing_failed()}
						>
							{#snippet actions()}
								{#if canEdit}
									<Button
										type="button"
										variant="outline"
										size="sm"
										onclick={() => onRetryAnalysis(media!)}
									>
										{m.common_retry()}
									</Button>
								{/if}
							{/snippet}
						</InlineNotice>
					</div>
				{/if}
			{/if}
			<div class="col-span-full">
				<dt class="text-xs text-muted-foreground">{m.common_tags()}</dt>
				<dd class="mt-1.5 flex flex-wrap items-center gap-1.5">
					{#each media.tags as tagID (tagID)}
						{@const tag = tags.find((item) => item.id === tagID)}
						{#if tag}
							<span
								class="max-w-full rounded-full border bg-secondary px-2.5 py-1 text-xs font-medium"
								><bdi>{tag.name}</bdi></span
							>
						{/if}
					{/each}
					{#if canEdit}
						<MediaTagPicker
							{tags}
							selectedIds={media.tags}
							canEdit
							onToggle={(tagID, selected) => onToggleTag(media!.id, tagID, selected)}
							onCreate={(name) => onCreateTag(media!.id, name)}
						/>
					{/if}
				</dd>
			</div>
		</dl>
		<GridAltEditor
			mediaId={media.id}
			value={altText}
			savedValue={media.alt_text}
			{canEdit}
			variant="panel"
			onChange={(next) => (altText = next)}
			onCommit={() => onSaveAlt(media, altText)}
		/>
	</div>
</div>
