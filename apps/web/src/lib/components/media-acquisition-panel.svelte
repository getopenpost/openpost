<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { untrack } from 'svelte';
	import { ditherMask } from '@openpost/dither/engine';
	import { captureTelemetryEvent } from '@openpost/telemetry';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import DropStack from '#lib/components/drop-stack.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import CameraCapture from '#lib/components/camera-capture.svelte';
	import StockMediaBrowser from '#lib/components/stock-media-browser.svelte';
	import VideoEditorDialog from '#lib/components/video-editor-dialog.svelte';
	import { uploadMediaFile, type MediaUploadResult } from '#lib/media-upload-client.ts';
	import {
		MEDIA_IMAGE_MAX_BYTES,
		MEDIA_VIDEO_MAX_BYTES,
		isVideoMediaFile as isVideoFile,
		mediaFileSignature,
		mediaInputRejection,
		selectMediaInputFiles,
		type MediaInputRejectionReason,
		type MediaInputRules
	} from '#lib/media-input.ts';
	import { formatBytes } from '#lib/video/constraints.ts';
	import { videoPreparationErrorMessage } from '#lib/video/errors.ts';
	import type {
		VideoConstraint,
		VideoPreparationProgress,
		VideoPreparationStage
	} from '#lib/video/types.ts';
	import type { StockAsset } from '#lib/stock-media.ts';
	import type { StockMediaProvenance } from '#lib/stock-media.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ProgressMeter from '#lib/components/progress-meter.svelte';

	type AcquisitionMode = 'device' | 'camera' | 'stock';
	type QueueStatus = 'ready' | 'uploading' | 'success' | 'error';

	interface QueueItem {
		id: string;
		file: File;
		preparedFile?: File;
		previewURL: string;
		status: QueueStatus;
		progress: number;
		progressIndeterminate: boolean;
		stage: VideoPreparationStage | 'ready';
		error: string;
		source: 'upload' | 'camera' | 'stock_import';
		provenance?: StockMediaProvenance;
		result?: MediaUploadResult;
	}

	let {
		mode,
		workspaceId,
		accept = ['image/*', 'video/*', 'audio/*'],
		maxFiles = 10,
		retentionClass = 'library',
		tagId,
		videoConstraints = [],
		initialFiles = [],
		autoUpload = true,
		onInitialFilesConsumed,
		onDeviceFiles,
		onUploaded
	}: {
		mode: AcquisitionMode;
		workspaceId: string;
		accept?: string[];
		maxFiles?: number;
		retentionClass?: 'library' | 'temporary';
		tagId?: string;
		videoConstraints?: VideoConstraint[];
		initialFiles?: File[];
		/** Start uploading device files as soon as they are added. */
		autoUpload?: boolean;
		onInitialFilesConsumed?: () => void;
		/** Takes device files instead of queueing them here. */
		onDeviceFiles?: (files: File[]) => void;
		onUploaded: (
			results: MediaUploadResult[],
			outcome: { allSucceeded: boolean }
		) => void | Promise<void>;
	} = $props();

	let queue = $state.raw<QueueItem[]>([]);
	let fileInput = $state<HTMLInputElement | null>(null);
	let dragging = $state(false);
	let dragExpiry: ReturnType<typeof setTimeout> | undefined;
	let busy = $state(false);
	let error = $state('');
	let currentController: AbortController | null = null;
	let disposed = false;
	let videoEditorOpen = $state(false);
	let videoEditorFile = $state.raw<File | null>(null);
	let resolveVideoEdit: ((file: File | null) => void) | null = null;

	const readyCount = $derived(queue.filter((item) => item.status === 'ready').length);
	const pending = $derived(
		queue.filter((item) => item.status === 'ready' || item.status === 'uploading').length
	);

	/** Files queued or uploading, which closing the dialog would discard. */
	export function pendingCount(): number {
		return pending;
	}
	const successfulCount = $derived(queue.filter((item) => item.status === 'success').length);
	const allowedVideoAspectRatios = $derived(
		videoConstraints.flatMap((constraint) => constraint.aspect_ratios ?? [])
	);
	const stockAccept = $derived(
		acceptsKind('image') && acceptsKind('video') ? 'both' : acceptsKind('video') ? 'video' : 'photo'
	);
	const uploadLimits = $derived(uploadLimitMessage());

	function initialize(): () => void {
		untrack(() => {
			if (initialFiles.length > 0) {
				addDeviceFiles(initialFiles);
				onInitialFilesConsumed?.();
			}
		});
		return () => {
			disposed = true;
			clearTimeout(dragExpiry);
			currentController?.abort();
			completeVideoEdit(null);
			for (const item of queue) revokePreview(item.previewURL);
		};
	}

	function acceptsKind(kind: 'image' | 'video' | 'audio'): boolean {
		return accept.some(
			(candidate) =>
				candidate === '*/*' || candidate === `${kind}/*` || candidate.startsWith(`${kind}/`)
		);
	}

	function uploadLimitMessage(): string {
		const images = acceptsKind('image');
		const videos = acceptsKind('video');
		const audio = acceptsKind('audio');
		const input = { maximum: maxFiles };
		if (images && videos && audio) return m.media_upload_limits_all(input);
		if (images && videos) return m.media_upload_limits_images_videos(input);
		if (images && audio) return m.media_upload_limits_images_audio(input);
		if (videos && audio) return m.media_upload_limits_videos_audio(input);
		if (images) return m.media_upload_limits_images(input);
		if (videos) return m.media_upload_limits_videos(input);
		if (audio) return m.media_upload_limits_audio(input);
		return m.media_upload_limits_files(input);
	}

	function handlePaste(event: ClipboardEvent): void {
		if (mode !== 'device') return;
		const files = Array.from(event.clipboardData?.files ?? []);
		if (files.length === 0) return;
		event.preventDefault();
		addDeviceFiles(files);
	}

	/** Queues device files and, unless the caller confirms first, starts uploading. */
	function addDeviceFiles(files: File[]): void {
		if (onDeviceFiles) {
			if (files.length > 0) onDeviceFiles(files);
			return;
		}
		const additions = addFiles(files, 'upload');
		if (autoUpload && additions.some((item) => item.status === 'ready')) void uploadReady();
	}

	function clearDrag() {
		clearTimeout(dragExpiry);
		dragging = false;
	}

	function trackDrag(event: DragEvent) {
		event.preventDefault();
		if (!event.dataTransfer?.types.includes('Files')) return;
		dragging = true;
		// Native file drags can stop sending dragover without a final dragleave on Escape.
		clearTimeout(dragExpiry);
		dragExpiry = setTimeout(clearDrag, 1000);
	}

	function handleDrop(event: DragEvent): void {
		event.preventDefault();
		clearDrag();
		addDeviceFiles(Array.from(event.dataTransfer?.files ?? []));
	}

	function handleFileInput(): void {
		const files = Array.from(fileInput?.files ?? []);
		if (files.length > 0) addDeviceFiles(files);
		if (fileInput) fileInput.value = '';
	}

	function inputRules(): MediaInputRules {
		return {
			accept,
			maxBytes: MEDIA_IMAGE_MAX_BYTES,
			maxVideoBytes: MEDIA_VIDEO_MAX_BYTES,
			maxFiles
		};
	}

	function mediaInputErrorMessage(file: File, reason: MediaInputRejectionReason): string {
		switch (reason) {
			case 'empty':
				return m.media_upload_empty_file({ name: file.name });
			case 'unsupported':
				return m.media_upload_unsupported({ name: file.name });
			case 'video_too_large':
				return m.media_upload_video_too_large({ name: file.name });
			case 'file_too_large':
				return m.media_upload_file_too_large({ name: file.name });
			case 'duplicate':
				return m.media_upload_duplicates();
			case 'capacity':
				return m.media_upload_too_many({ maximum: maxFiles });
		}
	}

	function createQueueItem(
		file: File,
		validationError: string,
		status: QueueStatus,
		source: QueueItem['source'],
		provenance?: StockMediaProvenance
	): QueueItem {
		return {
			id: crypto.randomUUID(),
			file,
			previewURL:
				file.type.startsWith('image/') || isVideoFile(file) ? URL.createObjectURL(file) : '',
			status,
			progress: 0,
			progressIndeterminate: false,
			stage: 'ready' as const,
			error: validationError,
			source,
			provenance
		};
	}

	function addFiles(
		files: File[],
		source: QueueItem['source'],
		provenance?: StockMediaProvenance
	): QueueItem[] {
		error = '';
		const remaining = Math.max(0, maxFiles - queue.length);
		const selection = selectMediaInputFiles(
			files,
			inputRules(),
			queue.map((item) => mediaFileSignature(item.file))
		);
		const skipped = new Set(
			selection.rejected
				.filter(({ reason }) => reason === 'duplicate' || reason === 'capacity')
				.map(({ file }) => file)
		);
		const invalidReasons = new Map<File, MediaInputRejectionReason>();
		for (const { file, reason } of selection.rejected) {
			if (!skipped.has(file)) invalidReasons.set(file, reason);
		}
		const additions = files.flatMap((file) => {
			if (skipped.has(file)) return [];
			const reason = invalidReasons.get(file);
			if (reason) {
				return [
					createQueueItem(file, mediaInputErrorMessage(file, reason), 'error', source, provenance)
				];
			}
			return [createQueueItem(file, '', 'ready', source, provenance)];
		});
		queue = [...queue, ...additions];
		if (files.length > remaining) {
			error = m.media_upload_too_many({ maximum: maxFiles });
		} else if (files.length > 0 && additions.length === 0) {
			error = m.media_upload_duplicates();
		}
		return additions;
	}

	function validateFile(file: File): string {
		const rejection = mediaInputRejection(file, inputRules());
		if (!rejection) return '';
		return mediaInputErrorMessage(file, rejection.reason);
	}

	async function uploadReady(): Promise<void> {
		if (disposed || busy || !workspaceId) return;
		busy = true;
		error = '';
		const completed: MediaUploadResult[] = [];
		const attempted = new Set<string>();
		try {
			// Files added while a run is going join it.
			for (;;) {
				const item = queue.find((entry) => entry.status === 'ready' && !attempted.has(entry.id));
				if (!item) break;
				attempted.add(item.id);
				const result = await uploadOne(item);
				if (disposed) return;
				if (result) completed.push(result);
			}
			if (completed.length > 0) {
				captureTelemetryEvent('media uploaded', {
					count: completed.length,
					source: 'upload'
				});
				await onUploaded(completed, {
					allSucceeded: queue.length > 0 && queue.every((item) => item.status === 'success')
				});
			}
		} finally {
			busy = false;
			currentController = null;
		}
	}

	async function uploadOne(item: QueueItem): Promise<MediaUploadResult | null> {
		updateItem(item.id, {
			status: 'uploading',
			progress: 0,
			progressIndeterminate: false,
			stage: 'uploading',
			error: ''
		});
		const controller = new AbortController();
		currentController = controller;
		try {
			let uploadFile = item.preparedFile ?? item.file;
			if (!item.preparedFile && isVideoFile(item.file) && videoConstraints.length > 0) {
				const edited = await requestVideoEdit(item.file);
				if (!edited) {
					updateItem(item.id, {
						status: 'ready',
						progress: 0,
						progressIndeterminate: false,
						stage: 'ready'
					});
					return null;
				}
				uploadFile = edited;
				updateItem(item.id, { preparedFile: edited });
			}
			const result = await uploadMediaFile({
				workspaceId,
				file: uploadFile,
				source: item.source,
				retentionClass,
				tagId,
				stockProvenance: item.provenance,
				videoConstraints,
				signal: controller.signal,
				onProgress: (progress) => updateProgress(item.id, progress)
			});
			controller.signal.throwIfAborted();
			updateItem(item.id, {
				status: 'success',
				progress: 1,
				stage: 'finalizing',
				result
			});
			return result;
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === 'AbortError') {
				updateItem(item.id, {
					status: 'ready',
					progress: 0,
					progressIndeterminate: false,
					stage: 'ready'
				});
				return null;
			}
			updateItem(item.id, {
				status: 'error',
				error: videoPreparationErrorMessage(cause, m.media_picker_upload_failed())
			});
			return null;
		}
	}

	async function capturePhoto(file: File): Promise<void> {
		if (disposed || busy) return;
		const [item] = addFiles([file], 'camera');
		if (!item || item.status === 'error') {
			error = item?.error || m.media_picker_upload_failed();
			return;
		}
		busy = true;
		try {
			const result = await uploadOne(item);
			if (result) {
				captureTelemetryEvent('media uploaded', { count: 1, source: 'camera' });
				await onUploaded([result], { allSucceeded: true });
			} else error = queue.find((candidate) => candidate.id === item.id)?.error || '';
		} finally {
			busy = false;
			currentController = null;
		}
	}

	async function addStockMedia(file: File, asset: StockAsset): Promise<void> {
		if (disposed || busy) return;
		const [item] = addFiles([file], 'stock_import', stockProvenance(asset));
		if (!item || item.status === 'error') {
			error = item?.error || m.media_picker_upload_failed();
			return;
		}
		busy = true;
		try {
			const result = await uploadOne(item);
			if (result) {
				captureTelemetryEvent('media uploaded', {
					count: 1,
					source: 'stock_import'
				});
				await onUploaded([result], { allSucceeded: true });
			} else error = queue.find((candidate) => candidate.id === item.id)?.error || '';
		} finally {
			busy = false;
			currentController = null;
		}
	}

	function stockProvenance(asset: StockAsset): StockMediaProvenance {
		return {
			provider: asset.provider,
			external_id: asset.external_id,
			source_url: asset.source_url,
			creator_name: asset.creator_name,
			creator_url: asset.creator_url,
			license_name: asset.license_name,
			license_url: asset.license_url,
			attribution_text: asset.attribution_text
		};
	}

	function updateProgress(id: string, progress: VideoPreparationProgress): void {
		updateItem(id, {
			progress: Math.max(0, Math.min(1, progress.fraction)),
			progressIndeterminate: progress.indeterminate ?? false,
			stage: progress.stage
		});
	}

	function updateItem(id: string, patch: Partial<QueueItem>): void {
		queue = queue.map((item) => (item.id === id ? { ...item, ...patch } : item));
	}

	function removeItem(id: string): void {
		const item = queue.find((candidate) => candidate.id === id);
		if (item) revokePreview(item.previewURL);
		queue = queue.filter((candidate) => candidate.id !== id);
	}

	function retryItem(id: string): void {
		updateItem(id, {
			status: 'ready',
			progress: 0,
			progressIndeterminate: false,
			stage: 'ready',
			error: ''
		});
		void uploadReady();
	}

	function clearFinished(): void {
		for (const item of queue) {
			if (item.status === 'success') revokePreview(item.previewURL);
		}
		queue = queue.filter((item) => item.status !== 'success');
	}

	function cancelCurrent(): void {
		currentController?.abort();
	}

	function requestVideoEdit(file: File): Promise<File | null> {
		videoEditorFile = file;
		videoEditorOpen = true;
		return new Promise((resolve) => {
			resolveVideoEdit = resolve;
		});
	}

	function completeVideoEdit(file: File | null): void {
		videoEditorOpen = false;
		videoEditorFile = null;
		const resolve = resolveVideoEdit;
		resolveVideoEdit = null;
		resolve?.(file);
	}

	function uploadStage(item: Pick<QueueItem, 'file' | 'stage'>): string {
		switch (item.stage) {
			case 'ready':
				return m.media_upload_ready();
			case 'inspecting':
				return m.video_upload_inspecting();
			case 'remuxing':
				return m.video_upload_remuxing();
			case 'compressing':
				return m.video_upload_compressing();
			case 'uploading':
				return isVideoFile(item.file) ? m.video_upload_uploading() : m.common_uploading();
			case 'finalizing':
				return m.video_upload_finalizing();
			case 'processing':
				return m.video_upload_processing();
		}
	}

	function revokePreview(url: string): void {
		if (url) URL.revokeObjectURL(url);
	}
</script>

<svelte:window onpaste={handlePaste} onblur={clearDrag} ondragend={clearDrag} />

<div class="contents" {@attach initialize}></div>

{#if mode === 'device'}
	<div class="space-y-4">
		<button
			type="button"
			class:dropzone={queue.length === 0}
			class:dragging
			style:--drop-mask={queue.length === 0 ? ditherMask(0.25, { cell: 2 }) : undefined}
			class={[
				'group flex w-full items-center justify-center rounded-2xl border border-dashed text-center transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
				queue.length > 0 ? 'min-h-16 gap-3 px-4 py-3' : 'min-h-52 flex-col px-5 py-8',
				dragging
					? 'border-primary bg-primary/7'
					: 'border-border/80 bg-background shadow-sm hover:border-primary/45 hover:bg-primary/[0.025]'
			]}
			disabled={queue.length >= maxFiles}
			onclick={() => fileInput?.click()}
			ondragenter={trackDrag}
			ondragover={trackDrag}
			ondragleave={clearDrag}
			ondrop={handleDrop}
		>
			{#if queue.length > 0}
				<ThemeIcon role="add" class="size-4 text-primary" />
				<span class="text-sm font-medium">{m.media_upload_add_more()}</span>
			{:else}
				<DropStack open={dragging} />
				<span class="text-base font-semibold">
					{maxFiles === 1 ? m.media_upload_drop_title_one() : m.media_upload_drop_title()}
				</span>
				<span class="mt-4 rounded-full bg-muted/60 px-3 py-1 text-xs text-muted-foreground">
					{uploadLimits}
				</span>
			{/if}
		</button>
		<Input
			bind:ref={fileInput}
			type="file"
			tabindex={-1}
			aria-label={m.media_upload_add_more()}
			multiple={maxFiles > 1}
			accept={accept.join(',')}
			class="sr-only"
			onchange={handleFileInput}
		/>

		{#if error}
			<InlineNotice
				tone="error"
				message={error}
				dismissLabel={m.common_dismiss()}
				onDismiss={() => (error = '')}
			/>
		{/if}

		{#if queue.length > 0}
			<div class="overflow-hidden rounded-xl border">
				<div class="flex items-center justify-between gap-3 border-b bg-muted/20 px-3 py-2.5">
					<div>
						<p class="text-sm font-medium">{m.media_upload_queue()}</p>
						<p class="text-xs text-muted-foreground">
							{m.media_upload_queue_summary({
								count: queue.length,
								maximum: maxFiles
							})}
						</p>
					</div>
					{#if successfulCount > 0}
						<Button variant="ghost" size="sm" onclick={clearFinished} disabled={busy}>
							{m.common_clear_finished()}
						</Button>
					{/if}
				</div>
				<ul class="divide-y">
					{#each queue as item (item.id)}
						<li class="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3">
							<div
								class="flex size-12 items-center justify-center overflow-hidden rounded-lg bg-muted"
							>
								{#if item.previewURL && isVideoFile(item.file)}
									<video
										src={item.previewURL}
										class="size-full object-cover"
										muted
										playsinline
										preload="metadata"
										aria-label={item.file.name}
									></video>
								{:else if item.previewURL}
									<img src={item.previewURL} alt="" class="size-full object-cover" />
								{:else if item.file.type.startsWith('video/')}
									<ProtectedIcon icon="media-video" class="size-5 text-muted-foreground" />
								{:else if item.file.type.startsWith('audio/')}
									<ProtectedIcon icon="media-audio" class="size-5 text-muted-foreground" />
								{:else if item.file.type.startsWith('image/')}
									<ProtectedIcon icon="media-image" class="size-5 text-muted-foreground" />
								{:else}
									<ProtectedIcon icon="media-file" class="size-5 text-muted-foreground" />
								{/if}
							</div>
							<div class="min-w-0">
								<div class="flex min-w-0 items-center gap-2">
									<TruncatedText as="p" text={item.file.name} class="text-sm font-medium" />
									<span class="shrink-0 text-xs text-muted-foreground tabular-nums">
										<bdi>{formatBytes(item.file.size)}</bdi>
									</span>
								</div>
								{#if item.error}
									<p class="mt-1 text-xs text-destructive" role="alert">
										{item.error}
									</p>
								{:else}
									<p
										class="mt-1 text-xs text-muted-foreground"
										role="status"
										aria-live="polite"
										aria-atomic="true"
									>
										{item.status === 'success' ? m.media_upload_complete() : uploadStage(item)}
										{#if item.status === 'uploading' && !item.progressIndeterminate}
											<span aria-hidden="true">· {Math.round(item.progress * 100)}%</span>
										{/if}
									</p>
								{/if}
								{#if item.status === 'uploading'}
									<ProgressMeter
										class="mt-2"
										fraction={item.progressIndeterminate ? null : item.progress}
										label={`${item.file.name}: ${uploadStage(item)}`}
										phase={item.stage}
									/>
								{/if}
							</div>
							<div class="flex items-center">
								{#if item.status === 'uploading'}
									<Button
										variant="ghost"
										size="icon-sm"
										onclick={cancelCurrent}
										aria-label={m.video_upload_cancel()}
									>
										<ThemeIcon role="close" />
									</Button>
								{:else if item.status === 'success'}
									<span
										class="flex size-8 items-center justify-center text-success-foreground"
										role="img"
										aria-label={m.media_upload_complete()}
									>
										<ProtectedIcon icon="success" class="size-4" />
									</span>
								{:else if item.status === 'error' && !validateFile(item.file)}
									<Button
										variant="ghost"
										size="icon-sm"
										onclick={() => retryItem(item.id)}
										aria-label={m.common_retry()}
									>
										<ThemeIcon role="refresh" />
									</Button>
								{/if}
								{#if item.status !== 'uploading'}
									<Button
										variant="ghost"
										size="icon-sm"
										onclick={() => removeItem(item.id)}
										aria-label={m.media_upload_remove({ name: item.file.name })}
									>
										<ThemeIcon role="delete" />
									</Button>
								{/if}
							</div>
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		{#if readyCount > 0 && !busy}
			<div class="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 bg-background py-2">
				<Button onclick={uploadReady} disabled={readyCount === 0 || !workspaceId}>
					{#if busy}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="upload" />
					{/if}
					{readyCount === 1
						? m.media_upload_one_file_action()
						: m.media_upload_files_action({ count: readyCount })}
				</Button>
			</div>
		{/if}
	</div>
{:else if mode === 'camera'}
	<div class="mx-auto w-full max-w-2xl">
		<CameraCapture onCapture={capturePhoto} />
		{#if busy}
			<p class="mt-3 flex items-center gap-2 text-sm text-muted-foreground" role="status">
				<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
				{m.common_uploading()}
			</p>
		{/if}
		{#if error}<InlineNotice tone="error" message={error} />{/if}
	</div>
{:else}
	<div class="space-y-3">
		<StockMediaBrowser accept={stockAccept} onSelect={addStockMedia} />
		{#if error}
			<InlineNotice
				tone="error"
				message={error}
				dismissLabel={m.common_dismiss()}
				onDismiss={() => (error = '')}
			/>
		{/if}
	</div>
{/if}

<VideoEditorDialog
	bind:open={videoEditorOpen}
	file={videoEditorFile}
	allowedAspectRatios={allowedVideoAspectRatios}
	onConfirm={(file) => completeVideoEdit(file)}
	onSkip={(file) => completeVideoEdit(file)}
	onCancel={() => completeVideoEdit(null)}
/>

<style>
	.dropzone {
		position: relative;
	}

	/* Keep the button as the drag target when crossing the icon or labels. */
	.dropzone > span {
		pointer-events: none;
	}

	@media (forced-colors: none) {
		:global([data-theme-decoration='dither']) .dropzone:enabled::before {
			content: '';
			position: absolute;
			inset: 0;
			border-radius: inherit;
			pointer-events: none;
			mask-image: var(--drop-mask);
			box-shadow: inset 0 0 16px 3px var(--primary);
			opacity: 0.16;
		}

		:global([data-theme-decoration='dither']) .dropzone.dragging:enabled::before {
			opacity: 0.5;
		}

		@media (prefers-reduced-motion: no-preference) {
			.dropzone::before {
				transition: opacity var(--theme-motion-hover-duration) var(--theme-motion-hover-easing);
			}
		}
	}
</style>
