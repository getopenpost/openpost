<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		ComposerSessionMediaQueue,
		type PasteMediaUploadItem
	} from '#lib/composer/media-queue.ts';
	import type { MediaUploadResult } from '#lib/media-upload-client.ts';

	interface Props {
		uploads: PasteMediaUploadItem[];
		mediaCount: number;
		queue: ComposerSessionMediaQueue<MediaUploadResult>;
	}

	let { uploads, mediaCount, queue }: Props = $props();
</script>

{#each uploads as upload (upload.id)}
	{@const active = upload.status === 'uploading' || upload.status === 'queued'}
	<div
		class="relative self-start overflow-hidden rounded-lg bg-muted"
		data-testid="composer-paste-upload"
		data-status={upload.status}
		role="group"
		aria-label={upload.file.name}
		aria-busy={upload.status === 'queued' || upload.status === 'uploading'}
	>
		<img
			src={upload.previewURL}
			alt=""
			class="{mediaCount === 1
				? 'max-h-[min(44dvh,24rem)]'
				: 'aspect-square'} w-full object-contain"
		/>
		{#if active}
			<!-- The picture is already here, so the upload only needs its progress and a way out. -->
			<button
				type="button"
				class="absolute end-1.5 top-1.5 flex size-7 items-center justify-center rounded-md bg-black/65 text-white hover:bg-black/85 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none [@media(pointer:coarse)]:size-11"
				onclick={() =>
					upload.status === 'uploading' ? queue.cancel(upload.id) : queue.remove(upload.id)}
				aria-label={`${m.common_cancel()}: ${upload.file.name}`}
			>
				<ThemeIcon role="close" class="size-4" />
			</button>
			<div class="absolute inset-x-0 bottom-0 bg-black/65 p-2 text-xs text-white">
				<div class="flex items-center justify-between gap-2">
					<TruncatedText as="p" text={upload.file.name} class="min-w-0" />
					{#if upload.progress !== null}
						<span class="shrink-0 tabular-nums">{Math.round(upload.progress * 100)}%</span>
					{/if}
				</div>
				<div
					class="mt-1.5 h-1 overflow-hidden rounded-full bg-white/30"
					role="progressbar"
					aria-label={`${m.common_upload()}: ${upload.file.name}`}
					aria-valuemin="0"
					aria-valuemax="100"
					aria-valuenow={upload.progress === null ? undefined : Math.round(upload.progress * 100)}
				>
					<div
						class="h-full origin-left rounded-full bg-white transition-transform duration-200 ease-out motion-reduce:transition-none rtl:origin-right"
						style:transform={`scaleX(${upload.progress ?? 0})`}
					></div>
				</div>
			</div>
		{:else}
			<div
				class="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/65 p-3 text-center text-white"
			>
				<p
					class="line-clamp-3 text-xs font-medium"
					role={upload.status === 'failed' ? 'alert' : 'status'}
				>
					{upload.file.name}: {upload.status === 'failed'
						? upload.error || m.compose_upload_failed()
						: m.media_upload_ready()}
				</p>
				<div class="flex flex-wrap justify-center gap-2">
					<button
						type="button"
						class="flex items-center gap-1 rounded-md bg-white px-3 py-1.5 text-xs font-medium text-black hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black focus-visible:outline-none"
						onclick={() => queue.retry(upload.id)}
						aria-label={`${m.common_retry()}: ${upload.file.name}`}
					>
						<ThemeIcon role="refresh" class="size-3.5" />
						{m.common_retry()}
					</button>
					<button
						type="button"
						class="rounded-md bg-black/65 px-3 py-1.5 text-xs font-medium hover:bg-black/85 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
						onclick={() => queue.remove(upload.id)}
						aria-label={m.media_upload_remove({ name: upload.file.name })}
					>
						{m.compose_remove_media()}
					</button>
				</div>
			</div>
		{/if}
	</div>
{/each}
