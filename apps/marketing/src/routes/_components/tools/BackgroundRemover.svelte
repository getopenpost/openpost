<script lang="ts">
	import { CopyFeedback } from './copy-feedback.svelte';
	import { onDestroy } from 'svelte';
	import { Check, Clipboard, Download, LoaderCircle, RotateCcw, X } from '@lucide/svelte';
	import { Button } from '@openpost/ui/components/button';
	import {
		BACKGROUND_REMOVAL_MAX_INPUT_BYTES,
		BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION,
		BACKGROUND_REMOVAL_MAX_OUTPUT_PIXELS,
		ImageEditorBackgroundRemoval,
		type BackgroundRemovalProgress
	} from '#lib/image-editor/background-removal.ts';
	import BeforeAfterImage from './BeforeAfterImage.svelte';
	import LocalImageDropZone from './LocalImageDropZone.svelte';

	type ToolPhase = 'empty' | 'ready' | 'processing' | 'complete' | 'error';

	const removal = new ImageEditorBackgroundRemoval();
	let phase = $state<ToolPhase>('empty');
	let sourceFile = $state<File>();
	let sourceUrl = $state('');
	let resultBlob = $state<Blob>();
	let resultUrl = $state('');
	let error = $state('');
	let progress = $state<BackgroundRemovalProgress>({ stage: '', progress: 0 });
	let comparison = $state(50);
	let requestVersion = 0;
	let destroyed = false;

	const filename = $derived(
		sourceFile ? `${sourceFile.name.replace(/\.[^.]+$/u, '') || 'image'}-no-background.png` : ''
	);
	const progressPercent = $derived(Math.max(0, Math.min(100, Math.round(progress.progress * 100))));
	const progressLabel = $derived(formatProgress(progress));

	function formatProgress(value: BackgroundRemovalProgress): string {
		if (value.stage === 'Preparing an optimized processing copy') return 'Preparing image';
		if (value.stage === 'Restoring original resolution') return 'Restoring original size';
		if (value.stage === 'Using CPU fallback') return 'Switching to a compatible processor';
		if (value.stage.startsWith('fetch:')) return 'Loading the removal model';
		return 'Removing background';
	}

	function revoke(url: string) {
		if (url) URL.revokeObjectURL(url);
	}

	function clearResult() {
		requestVersion += 1;
		removal.cancel();
		revoke(resultUrl);
		resultUrl = '';
		resultBlob = undefined;
		progress = { stage: '', progress: 0 };
	}

	function reset() {
		clearResult();
		revoke(sourceUrl);
		sourceUrl = '';
		sourceFile = undefined;
		error = '';
		phase = 'empty';
		comparison = 50;
	}

	async function useFile(file: File) {
		clearResult();
		const version = requestVersion;
		revoke(sourceUrl);
		sourceUrl = '';
		sourceFile = undefined;
		error = '';
		if (!file.type.startsWith('image/')) {
			error = 'Choose an image file.';
			phase = 'error';
			return;
		}
		if (file.size > BACKGROUND_REMOVAL_MAX_INPUT_BYTES) {
			error = 'Choose an image smaller than 25 MB.';
			phase = 'error';
			return;
		}
		try {
			const bitmap = await createImageBitmap(file);
			const tooLarge =
				bitmap.width * bitmap.height > BACKGROUND_REMOVAL_MAX_OUTPUT_PIXELS ||
				bitmap.width > BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION ||
				bitmap.height > BACKGROUND_REMOVAL_MAX_OUTPUT_DIMENSION;
			bitmap.close();
			if (destroyed || version !== requestVersion) return;
			if (tooLarge) {
				error = 'Choose an image no larger than 40 megapixels or 8192 pixels on one side.';
				phase = 'error';
				return;
			}
		} catch {
			if (destroyed || version !== requestVersion) return;
			error = 'This image could not be opened. Try a PNG, JPEG, or WebP file.';
			phase = 'error';
			return;
		}
		if (destroyed || version !== requestVersion) return;
		sourceFile = file;
		sourceUrl = URL.createObjectURL(file);
		phase = 'ready';
		await removeBackground();
	}

	async function removeBackground() {
		if (!sourceFile || phase === 'processing') return;
		revoke(resultUrl);
		resultUrl = '';
		resultBlob = undefined;
		phase = 'processing';
		error = '';
		progress = { stage: 'Starting', progress: 0 };
		const version = ++requestVersion;
		try {
			const result = await removal.remove(sourceFile, '/image-editor-models/', (next) => {
				if (!destroyed && version === requestVersion) progress = next;
			});
			if (destroyed || version !== requestVersion) return;
			resultBlob = result;
			resultUrl = URL.createObjectURL(result);
			phase = 'complete';
		} catch (cause) {
			if (destroyed || version !== requestVersion) return;
			if (cause instanceof DOMException && cause.name === 'AbortError') {
				phase = 'ready';
				return;
			}
			error = cause instanceof Error ? cause.message : 'Background removal failed. Try again.';
			phase = 'error';
		}
	}

	function cancel() {
		requestVersion += 1;
		removal.cancel();
		phase = sourceFile ? 'ready' : 'empty';
	}

	function download() {
		if (!resultUrl) return;
		const link = document.createElement('a');
		link.href = resultUrl;
		link.download = filename;
		link.click();
	}

	const clipboard = new CopyFeedback(() => resultBlob);

	onDestroy(() => {
		destroyed = true;
		requestVersion += 1;
		removal.dispose();
		revoke(sourceUrl);
		revoke(resultUrl);
	});
</script>

<div class="background-remover">
	{#if phase === 'empty' || (!sourceFile && phase === 'error')}
		<LocalImageDropZone
			onfile={useFile}
			maxBytes={BACKGROUND_REMOVAL_MAX_INPUT_BYTES}
			hint="PNG, JPEG, or WebP. Up to 25 MB, 40 MP, and 8192 px per side."
			onerror={(message) => {
				error = message;
				phase = 'error';
			}}
		/>
	{:else if sourceFile}
		<div class="workspace">
			<div class="workspace-bar">
				<div class="file-name">
					<span>{sourceFile.name}</span>
					<small>{(sourceFile.size / 1024 / 1024).toFixed(1)} MB</small>
				</div>
				<button
					class="icon-button focus-ring"
					type="button"
					aria-label="Choose another image"
					onclick={reset}
				>
					<X size={18} />
				</button>
			</div>

			<div class="preview" class:is-processing={phase === 'processing'}>
				{#if resultUrl}
					<BeforeAfterImage
						before={sourceUrl}
						after={resultUrl}
						beforeAlt="Original upload"
						afterAlt="Background removed"
						beforeLabel="Original"
						afterLabel="Removed"
						bind:value={comparison}
						ariaLabel="Compare original and result"
					/>
				{:else}
					<img src={sourceUrl} alt="Original upload" />
				{/if}

				{#if phase === 'processing'}
					<div class="progress-card" role="status" aria-live="polite">
						<LoaderCircle class="spinner" size={24} />
						<strong>{progressLabel}</strong>
						<div class="progress-track" aria-hidden="true">
							<span style={`width: ${progressPercent}%`}></span>
						</div>
						<small>{progressPercent}%</small>
						<Button variant="outline" size="sm" onclick={cancel}>Cancel</Button>
					</div>
				{/if}
			</div>

			{@render resultActions()}
		</div>
	{/if}

	{#if clipboard.failed}
		<p role="alert" class="mt-3 text-sm text-destructive">
			Couldn’t copy the image. Download the PNG instead.
		</p>
	{/if}
	{#if error}
		<p class="error" role="alert">{error}</p>
	{/if}
	<p class="local-note">
		The first image downloads up to 70 MB of model files. Later images reuse them.
	</p>
</div>

{#snippet resultActions()}
	<div class="actions">
		{#if phase === 'complete'}
			<Button onclick={download}><Download data-icon="inline-start" /> Download PNG</Button>
			<Button
				variant="outline"
				onclick={() => resultBlob && clipboard.copy(resultBlob)}
				disabled={typeof ClipboardItem === 'undefined'}
			>
				{#if clipboard.copied}
					<Check data-icon="inline-start" /> Copied
				{:else}
					<Clipboard data-icon="inline-start" /> Copy PNG
				{/if}
			</Button>
			<p class="sr-only" aria-live="polite">{clipboard.copied}</p>
		{/if}
		{#if phase !== 'processing'}
			<Button variant={phase === 'complete' ? 'ghost' : 'default'} onclick={removeBackground}>
				<RotateCcw data-icon="inline-start" />
				{phase === 'ready' ? 'Remove background' : 'Try again'}
			</Button>
		{/if}
	</div>
{/snippet}

<style>
	.background-remover {
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
		padding: clamp(16px, 3vw, 28px);
	}
	.local-note,
	.file-name small {
		color: var(--muted-foreground);
	}
	.workspace {
		display: grid;
		gap: 16px;
	}
	.workspace-bar,
	.actions {
		display: flex;
		align-items: center;
	}
	.workspace-bar {
		justify-content: space-between;
		gap: 16px;
	}
	.file-name {
		display: grid;
		min-width: 0;
		font-size: 14px;
	}
	.file-name span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.icon-button {
		display: grid;
		width: 44px;
		height: 44px;
		flex: 0 0 auto;
		place-items: center;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--background);
		color: var(--foreground);
	}
	.preview {
		position: relative;
		display: grid;
		min-height: 300px;
		max-height: 620px;
		place-items: center;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 10px;
	}
	.preview > img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.preview > img {
		max-height: 620px;
	}
	.preview :global(.comparison) {
		width: 100%;
	}
	.is-processing > img {
		opacity: 0.5;
	}
	.progress-card {
		position: absolute;
		display: grid;
		width: min(280px, calc(100% - 32px));
		justify-items: center;
		gap: 10px;
		padding: 20px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: color-mix(in oklch, var(--background) 94%, transparent);
		backdrop-filter: blur(8px);
		text-align: center;
	}
	.progress-card :global(.spinner) {
		animation: spin 1s linear infinite;
		color: var(--primary);
	}
	.progress-card strong {
		font-size: 14px;
	}
	.progress-card small {
		font-variant-numeric: tabular-nums;
		color: var(--muted-foreground);
	}
	.progress-track {
		height: 5px;
		width: 100%;
		overflow: hidden;
		border-radius: 3px;
		background: var(--muted);
	}
	.progress-track span {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: var(--primary);
		transition: width 160ms ease;
	}
	.actions {
		flex-wrap: wrap;
		gap: 8px;
	}
	.error {
		margin-top: 14px;
		padding: 10px 12px;
		border: 1px solid color-mix(in oklch, var(--destructive) 35%, var(--border));
		border-radius: 8px;
		background: color-mix(in oklch, var(--destructive) 8%, transparent);
		color: var(--destructive);
		font-size: 13px;
	}
	.local-note {
		margin-top: 14px;
		font-size: 12px;
		text-align: center;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.progress-card :global(.spinner) {
			animation: none;
		}
		.progress-track span {
			transition: none;
		}
	}
	@media (max-width: 480px) {
		.background-remover {
			padding: 12px;
		}
		.preview {
			min-height: 260px;
		}
		.actions :global(a),
		.actions :global(button) {
			flex: 1 1 auto;
		}
	}
	@media (pointer: coarse) {
		.icon-button {
			width: 44px;
			height: 44px;
		}
	}
</style>
