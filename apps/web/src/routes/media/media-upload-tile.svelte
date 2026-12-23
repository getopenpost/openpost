<!--
	A file on its way into the library: its own picture, real progress, and, when
	it fails, the reason with Retry and Remove in the same place.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import ProgressMeter from '#lib/components/progress-meter.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { WallUpload } from './media-uploads.svelte.ts';
	import { wallRatio } from './wall-ratio.ts';

	let {
		upload,
		onRetry,
		onRemove
	}: {
		upload: WallUpload;
		onRetry: (id: string) => void;
		onRemove: (id: string) => void;
	} = $props();

	let ratio = $state(1);
	const name = $derived(upload.file.name);
	const failed = $derived(upload.status === 'failed');
</script>

<article
	class="wall-tile relative overflow-hidden rounded-lg bg-muted"
	style:--ratio={failed ? Math.max(1, ratio) : ratio}
	aria-label={name}
	data-upload-status={upload.status}
>
	{#if upload.kind === 'image' && upload.previewURL}
		<img
			src={upload.previewURL}
			alt=""
			class={['size-full object-cover', failed && 'opacity-30']}
			onload={(event) => {
				const image = event.currentTarget as HTMLImageElement;
				ratio = wallRatio(image.naturalWidth, image.naturalHeight);
			}}
		/>
	{:else if upload.kind === 'video' && upload.previewURL}
		<video
			src={upload.previewURL}
			class={['size-full object-cover', failed && 'opacity-30']}
			muted
			playsinline
			preload="metadata"
			aria-hidden="true"
			onloadedmetadata={(event) => {
				const video = event.currentTarget as HTMLVideoElement;
				ratio = wallRatio(video.videoWidth, video.videoHeight);
			}}
		></video>
	{:else if !failed}
		<div class="flex size-full items-center justify-center">
			<ProtectedIcon
				icon={upload.kind === 'audio' ? 'media-audio' : 'media-image'}
				class="size-10 text-muted-foreground/50"
			/>
		</div>
	{/if}

	{#if failed}
		<div class="absolute inset-0 flex flex-col justify-end gap-2 bg-background/80 p-2.5">
			<p
				class="line-clamp-4 text-xs font-medium wrap-anywhere text-destructive first-letter:uppercase"
				role="alert"
			>
				{upload.error}
			</p>
			<div class="flex flex-wrap gap-1.5">
				{#if upload.canRetry}
					<Button
						size="sm"
						variant="outline"
						class="[@media(pointer:coarse)]:h-11"
						aria-label={m.media_retry_upload({ name })}
						onclick={() => onRetry(upload.id)}
					>
						{m.common_retry()}
					</Button>
				{/if}
				<Button
					size="sm"
					variant="ghost"
					class="[@media(pointer:coarse)]:h-11"
					aria-label={m.media_upload_remove({ name })}
					onclick={() => onRemove(upload.id)}
				>
					{m.common_remove()}
				</Button>
			</div>
		</div>
	{:else}
		<div class="absolute inset-x-2 bottom-2 rounded-full bg-background/90 p-1 shadow-sm">
			<ProgressMeter
				fraction={upload.status === 'waiting' ? 0 : upload.progress}
				label={`${name}: ${m.common_uploading()}`}
				class="bg-foreground/15"
			/>
		</div>
		{#if upload.status !== 'done'}
			<Button
				variant="ghost"
				size="icon-sm"
				class="absolute end-1.5 top-1.5 rounded-full bg-background/90 shadow-sm hover:bg-background [@media(pointer:coarse)]:size-11"
				aria-label={m.video_upload_cancel()}
				onclick={() => onRemove(upload.id)}
			>
				<ThemeIcon role="close" class="size-3.5" />
			</Button>
		{/if}
	{/if}
</article>
