<script lang="ts">
	import { recorderErrorMessage } from '#lib/video-editor/recorder/error-message.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { onMount, untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import AppSelect from '#lib/components/app-select.svelte';
	import { Disclosure } from '#lib/components/editor-density/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import StudioToolHeader from '#lib/components/studio-tool-header.svelte';
	import { showToast } from '#lib/toast.ts';
	import { recordingExtension } from '#lib/video-editor/recorder/record-mime.ts';
	import {
		ScreenCaptureRecorder,
		listRecorderDevices,
		formatBytes,
		estimateBytesPerMinute,
		type RecorderKind
	} from '#lib/video-editor/recorder/recorder.svelte.ts';
	import { recorderPreferences } from '#lib/video-editor/recorder/recorder-preferences.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		recorderCloudRepository,
		saveRecorderArtifactsToCloud
	} from '#lib/video-editor/cloud/cloud-recording.ts';

	const recorder = new ScreenCaptureRecorder();
	const savedPreferences = untrack(() => recorderPreferences.value);
	let cameras = $state<MediaDeviceInfo[]>([]);
	let microphones = $state<MediaDeviceInfo[]>([]);
	let includeScreen = $state(savedPreferences.includeScreen);
	let includeCamera = $state(savedPreferences.includeCamera);
	let includeMic = $state(savedPreferences.includeMicrophone);
	let includeSystemAudio = $state(savedPreferences.includeSystemAudio);
	let cameraId = $state(savedPreferences.cameraDeviceId);
	let micId = $state(savedPreferences.microphoneDeviceId);
	let countdown = $state(String(savedPreferences.countdownSeconds));
	let plannedMinutes = $state(String(savedPreferences.plannedMinutes));
	let videoResolution = $state(savedPreferences.videoResolution);
	let videoFrameRate = $state(String(savedPreferences.videoFrameRate));
	let cameraFacingMode = $state(savedPreferences.cameraFacingMode);
	let noiseSuppression = $state(savedPreferences.noiseSuppression);
	let autoGainControl = $state(savedPreferences.autoGainControl);
	let screenPreviewEl = $state<HTMLVideoElement | null>(null);
	let cameraPreviewEl = $state<HTMLVideoElement | null>(null);
	let lastDownloads = $state<
		Array<{ url: string; name: string; kind: RecorderKind; size: number; scratchId?: string }>
	>([]);
	let lastCloudProject = $state<{ id: string; name: string } | null>(null);
	let storageMode = $state<'cloud' | 'local'>('cloud');
	let storageModeChosen = $state(false);
	let savingRecovery = $state(false);
	let savingRecording = $state(false);
	let handoffError = $state<string | null>(null);
	const handoffBusy = $derived(savingRecording || savingRecovery);
	const cloudWorkspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const cloudRepository = $derived(
		cloudWorkspaceId ? recorderCloudRepository(cloudWorkspaceId) : null
	);
	const hasRecoverableDownloads = $derived(
		lastDownloads.some((download) => download.scratchId !== undefined)
	);

	const hasSelection = $derived(includeScreen || includeCamera || includeMic);
	const micMeterWidth = $derived(Math.round(recorder.micLevel * 100));
	const elapsed = $derived.by(() => {
		const secs = Math.floor(recorder.elapsedMs / 1000);
		return `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
	});

	$effect(() => {
		if (!storageModeChosen) storageMode = cloudWorkspaceId ? 'cloud' : 'local';
	});

	function chooseStorage(mode: 'cloud' | 'local'): void {
		storageModeChosen = true;
		storageMode = mode;
	}

	function sourceLabel(kind: RecorderKind): string {
		if (kind === 'screen') return m.record_source_screen();
		if (kind === 'camera') return m.common_camera();
		return m.common_microphone();
	}

	function selectedFrameRate(): 24 | 30 | 60 {
		if (videoFrameRate === '24') return 24;
		if (videoFrameRate === '60') return 60;
		return 30;
	}

	function setVideoResolution(value: string): void {
		if (value !== '720p' && value !== '1080p' && value !== '2160p') return;
		videoResolution = value;
		recorderPreferences.set('videoResolution', value);
	}

	function setCameraFacingMode(value: string): void {
		if (value !== 'default' && value !== 'user' && value !== 'environment') return;
		cameraFacingMode = value;
		recorderPreferences.set('cameraFacingMode', value);
	}

	async function refreshDevices(): Promise<void> {
		try {
			const lists = await listRecorderDevices();
			cameras = lists.cameras;
			microphones = lists.microphones;
			if (cameraId && !cameras.some((device) => device.deviceId === cameraId)) {
				cameraId = '';
				recorderPreferences.set('cameraDeviceId', '');
			}
			if (micId && !microphones.some((device) => device.deviceId === micId)) {
				micId = '';
				recorderPreferences.set('microphoneDeviceId', '');
			}
		} catch {
			cameras = [];
			microphones = [];
		}
	}

	onMount(() => {
		let mounted = true;
		void refreshDevices();
		void recorder
			.loadRecoverableArtifacts()
			.then((artifacts) => {
				if (!mounted) return;
				lastDownloads = artifacts.map((artifact) => ({
					url: URL.createObjectURL(artifact.blob),
					name: `recording-${artifact.kind}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${recordingExtension(artifact.mimeType || artifact.blob.type)}`,
					kind: artifact.kind,
					size: artifact.sizeBytes,
					scratchId: artifact.scratchId
				}));
			})
			.catch(() => undefined);
		const handler = () => void refreshDevices();
		navigator.mediaDevices?.addEventListener?.('devicechange', handler);
		return () => {
			mounted = false;
			navigator.mediaDevices?.removeEventListener?.('devicechange', handler);
			queueMicrotask(() => void recorder.cancel());
			for (const d of lastDownloads) URL.revokeObjectURL(d.url);
		};
	});

	$effect(() => {
		if (screenPreviewEl && recorder.screenStream) {
			screenPreviewEl.srcObject = recorder.screenStream;
			void screenPreviewEl.play().catch(() => undefined);
		}
	});
	$effect(() => {
		if (cameraPreviewEl && recorder.cameraStream) {
			cameraPreviewEl.srcObject = recorder.cameraStream;
			void cameraPreviewEl.play().catch(() => undefined);
		}
	});

	async function handleStart(): Promise<void> {
		if (handoffBusy) return;
		handoffError = null;
		if (!hasSelection) {
			showToast(m.video_editor_recording_select_source(), 'error');
			return;
		}
		try {
			await recorder.startWithSelection(
				{
					screen: includeScreen,
					camera: includeCamera,
					microphone: includeMic
				},
				{
					cameraDeviceId: cameraId || null,
					microphoneDeviceId: micId || null,
					includeSystemAudio,
					countdownSeconds: Number(countdown) || 0,
					videoResolution,
					videoFrameRate: selectedFrameRate(),
					cameraFacingMode,
					noiseSuppression,
					autoGainControl
				}
			);
		} catch {
			showToast(recorderErrorMessage(recorder.error), 'error');
		}
	}

	async function handleStop(): Promise<void> {
		if (handoffBusy) return;
		const repository = cloudRepository;
		const destination = storageMode;
		savingRecording = true;
		handoffError = null;
		try {
			const artifacts = await recorder.stop();
			if (artifacts.length === 0) {
				showToast(m.video_editor_recording_cancelled(), 'info');
				return;
			}
			const downloads = artifacts.map((a) => {
				const ext = recordingExtension(a.mimeType || a.blob.type);
				const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
				const name = `recording-${a.kind}-${stamp}.${ext}`;
				const url = URL.createObjectURL(a.blob);
				return { url, name, kind: a.kind, size: a.blob.size, scratchId: a.scratchId };
			});
			lastDownloads = [...lastDownloads, ...downloads];
			if (destination === 'cloud' && repository) {
				const saved = await saveRecorderArtifactsToCloud(repository, artifacts);
				lastCloudProject = { id: saved.projectId, name: saved.name };
				for (const download of downloads) URL.revokeObjectURL(download.url);
				const savedScratchIds = new Set(artifacts.map((artifact) => artifact.scratchId));
				lastDownloads = lastDownloads.filter(
					(download) => !download.scratchId || !savedScratchIds.has(download.scratchId)
				);
				await recorder.discardArtifacts(artifacts);
				showToast(m.video_editor_saved_cloud(), 'success');
				return;
			}
			for (const download of downloads) {
				const anchor = document.createElement('a');
				anchor.href = download.url;
				anchor.download = download.name;
				anchor.click();
			}
			const localScratchIds = new Set(artifacts.map((artifact) => artifact.scratchId));
			lastDownloads = lastDownloads.map((download) =>
				download.scratchId && localScratchIds.has(download.scratchId)
					? { ...download, scratchId: undefined }
					: download
			);
			await recorder.discardArtifacts(artifacts);
			showToast(m.record_saved(), 'success');
		} catch (error) {
			handoffError = error instanceof Error ? error.message : recorderErrorMessage(recorder.error);
			showToast(handoffError, 'error');
		} finally {
			savingRecording = false;
		}
	}

	async function handleCancel(): Promise<void> {
		await recorder.cancel();
		showToast(m.record_discarded(), 'info');
	}

	async function handleDiscardRecovery(): Promise<void> {
		if (handoffBusy) return;
		handoffError = null;
		await recorder.clearRecoverableAndDiscard();
		for (const download of lastDownloads) {
			if (download.scratchId) URL.revokeObjectURL(download.url);
		}
		lastDownloads = lastDownloads.filter((download) => !download.scratchId);
	}

	async function handleSaveRecoveryToCloud(): Promise<void> {
		const repository = cloudRepository;
		const artifacts = recorder.lastArtifacts;
		if (!repository || artifacts.length === 0 || handoffBusy) return;
		savingRecovery = true;
		handoffError = null;
		try {
			const saved = await saveRecorderArtifactsToCloud(repository, artifacts);
			lastCloudProject = { id: saved.projectId, name: saved.name };
			const savedScratchIds = new Set(artifacts.map((artifact) => artifact.scratchId));
			for (const download of lastDownloads) {
				if (download.scratchId && savedScratchIds.has(download.scratchId)) {
					URL.revokeObjectURL(download.url);
				}
			}
			lastDownloads = lastDownloads.filter(
				(download) => !download.scratchId || !savedScratchIds.has(download.scratchId)
			);
			await recorder.discardArtifacts(artifacts);
			showToast(m.video_editor_saved_cloud(), 'success');
		} catch (error) {
			handoffError = error instanceof Error ? error.message : m.video_editor_recording_failed();
			showToast(handoffError, 'error');
		} finally {
			savingRecovery = false;
		}
	}

	const isRequesting = $derived(recorder.status === 'requesting');
	const isCountdown = $derived(recorder.status === 'countdown');
	const isStopping = $derived(recorder.status === 'stopping');
	const captureBusy = $derived(
		recorder.status === 'recording' || isCountdown || isRequesting || isStopping || handoffBusy
	);
	const perMin = $derived(
		estimateBytesPerMinute(
			{
				screen: includeScreen,
				camera: includeCamera,
				microphone: includeMic
			},
			{
				videoResolution,
				videoFrameRate: selectedFrameRate(),
				includeSystemAudio
			}
		)
	);
	const plannedEstimate = $derived(
		formatBytes(Math.ceil(perMin * (Number(plannedMinutes) || 5) * 1.2))
	);
</script>

<svelte:head>
	<title>{m.record_title()}</title>
</svelte:head>

<div
	dir="ltr"
	class="video-editor-theme flex min-h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
>
	<StudioToolHeader tool={m.record_title()} />

	<main class="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
		<!-- Preview -->
		<section
			class="editor-protected-surface relative hidden flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-[var(--video-editor-border)] bg-[var(--video-editor-canvas)] p-3 text-[var(--video-editor-text)] has-[*]:flex"
			data-editor-protected="capture-preview"
			aria-label={m.compose_preview()}
		>
			{#if !handoffBusy && (recorder.screenStream || recorder.cameraStream)}
				<div
					class={[
						'grid w-full gap-3',
						recorder.screenStream && recorder.cameraStream && 'sm:grid-cols-2'
					]}
				>
					{#if recorder.screenStream}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							bind:this={screenPreviewEl}
							class="max-h-[40dvh] w-full rounded-lg object-contain"
							playsinline
							muted
						></video>
					{/if}
					{#if recorder.cameraStream}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							bind:this={cameraPreviewEl}
							class="max-h-[40dvh] w-full rounded-lg object-contain"
							playsinline
							muted
						></video>
					{/if}
				</div>
			{/if}
			{#if handoffBusy}
				<div role="status" aria-live="polite" class="p-4 text-center text-sm">
					{m.common_saving()}
				</div>
			{:else if isRequesting}
				<p role="status" class="text-center text-sm text-[var(--video-editor-muted)]">
					{m.video_editor_recording_waiting()}
				</p>
			{:else if isCountdown}
				<p role="status" class="text-center text-3xl font-semibold tabular-nums">
					{m.video_editor_record_countdown_active({
						seconds: recorder.countdownRemaining ?? 0
					})}
				</p>
			{:else if recorder.status === 'recording'}
				<span class="font-mono text-lg tabular-nums" aria-live="polite">● {elapsed}</span>
			{:else if lastCloudProject}
				<div class="p-4 text-center text-sm" role="status">
					<p class="font-medium">{m.video_editor_saved_cloud()}</p>
					<p class="mt-1 text-[var(--video-editor-muted)]">{lastCloudProject.name}</p>
					<a
						href={`/video-editor/${lastCloudProject.id}?storage=cloud&workspace=edit`}
						class="mt-3 inline-flex min-h-11 items-center rounded border px-3 py-1.5 text-xs underline"
					>
						{m.editors_open_video()}
					</a>
				</div>
			{:else if lastDownloads.length > 0}
				<div class="p-4 text-center text-sm">
					{#if hasRecoverableDownloads}
						<p class="mb-2 text-warning-foreground">{m.video_editor_recovery_available()}</p>
					{:else if lastDownloads.length > 1}
						<p class="font-medium">
							{m.video_editor_recording_files_saved({ count: lastDownloads.length })}
						</p>
					{:else}
						<p class="font-medium">{m.record_saved()}</p>
					{/if}
					<div class="mt-3 flex flex-wrap justify-center gap-2">
						{#each lastDownloads as d (d.url)}
							<a
								href={d.url}
								download={d.name}
								class="inline-flex min-h-11 items-center rounded border px-3 py-1.5 text-xs underline"
							>
								{m.video_editor_recording_download({
									source: sourceLabel(d.kind)
								})} ({formatBytes(d.size)})
							</a>
						{/each}
					</div>
					{#if hasRecoverableDownloads}
						{#if storageMode === 'cloud' && cloudRepository}
							<Button
								class="mt-3 min-h-11"
								disabled={savingRecovery}
								onclick={handleSaveRecoveryToCloud}
							>
								{savingRecovery ? m.common_loading() : m.common_save_to_openpost()}
							</Button>
						{/if}
						<Button variant="ghost" class="mt-3 min-h-11" onclick={handleDiscardRecovery}>
							{m.video_editor_discard_recording()}
						</Button>
					{/if}
				</div>
			{/if}

			{#if handoffError || recorder.error}
				<div
					role="alert"
					class="w-full rounded-md border border-destructive/30 bg-destructive/10 p-2 text-xs text-destructive"
				>
					{handoffError ?? recorderErrorMessage(recorder.error)}
				</div>
			{/if}
		</section>

		{#if !captureBusy}
			<!-- Selection -->
			<fieldset
				class="mx-auto w-full max-w-xl space-y-3 rounded-xl border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-4"
			>
				<legend class="sr-only">{m.record_source_label()}</legend>
				<div class="flex flex-wrap gap-2">
					<label
						data-state={includeScreen ? 'checked' : 'unchecked'}
						class="flex min-h-11 min-w-0 flex-auto cursor-pointer items-center gap-2 rounded-md border border-field-border px-3 py-2 data-[state=checked]:border-navigation-active data-[state=checked]:bg-navigation-active data-[state=checked]:text-navigation-active-foreground"
					>
						<Checkbox
							bind:checked={includeScreen}
							onCheckedChange={(checked) =>
								recorderPreferences.set('includeScreen', checked === true)}
							aria-label={m.record_source_screen()}
						/>
						<span class="min-w-0 text-sm wrap-anywhere">{m.record_source_screen()}</span>
					</label>
					<label
						data-state={includeCamera ? 'checked' : 'unchecked'}
						class="flex min-h-11 min-w-0 flex-auto cursor-pointer items-center gap-2 rounded-md border border-field-border px-3 py-2 data-[state=checked]:border-navigation-active data-[state=checked]:bg-navigation-active data-[state=checked]:text-navigation-active-foreground"
					>
						<Checkbox
							bind:checked={includeCamera}
							onCheckedChange={(checked) =>
								recorderPreferences.set('includeCamera', checked === true)}
							aria-label={m.common_camera()}
						/>
						<span class="min-w-0 text-sm wrap-anywhere">{m.common_camera()}</span>
					</label>
					<label
						data-state={includeMic ? 'checked' : 'unchecked'}
						class="flex min-h-11 min-w-0 flex-auto cursor-pointer items-center gap-2 rounded-md border border-field-border px-3 py-2 data-[state=checked]:border-navigation-active data-[state=checked]:bg-navigation-active data-[state=checked]:text-navigation-active-foreground"
					>
						<Checkbox
							bind:checked={includeMic}
							onCheckedChange={(checked) =>
								recorderPreferences.set('includeMicrophone', checked === true)}
							aria-label={m.common_microphone()}
						/>
						<span class="min-w-0 text-sm wrap-anywhere">{m.common_microphone()}</span>
					</label>
				</div>

				<div class="flex flex-wrap gap-3">
					{#if includeCamera}
						<div class="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs">
							<span>{m.common_camera()}</span>
							<AppSelect
								value={cameraId}
								ariaLabel={m.common_camera()}
								options={[
									{ value: '', label: m.record_device_default() },
									...cameras.map((c) => ({
										value: c.deviceId,
										label: c.label || m.record_device_default()
									}))
								]}
								onValueChange={(value) => {
									cameraId = value;
									recorderPreferences.set('cameraDeviceId', value);
								}}
								class="h-11 w-full min-w-0"
							/>
						</div>
					{/if}
					{#if includeMic}
						<div class="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-xs">
							<span>{m.common_microphone()}</span>
							<AppSelect
								value={micId}
								ariaLabel={m.common_microphone()}
								options={[
									{ value: '', label: m.record_device_default() },
									...microphones.map((d) => ({
										value: d.deviceId,
										label: d.label || m.record_device_default()
									}))
								]}
								onValueChange={(value) => {
									micId = value;
									recorderPreferences.set('microphoneDeviceId', value);
								}}
								class="h-11 w-full min-w-0"
							/>
						</div>
					{/if}
				</div>

				<Disclosure label={m.common_more_options()} class="border-t border-b-0 pt-1">
					{#if cloudWorkspaceId}
						<div
							class="flex flex-wrap items-center gap-2 pb-2"
							role="group"
							aria-label={m.editor_storage_destination()}
						>
							<span class="text-xs">{m.editor_storage_destination()}</span>
							<div
								class="flex items-center gap-1 rounded-lg border border-[var(--video-editor-border)] p-1"
							>
								<Button
									size="sm"
									variant="ghost"
									class={storageMode === 'cloud'
										? 'bg-navigation-active text-navigation-active-foreground hover:bg-navigation-active'
										: ''}
									aria-pressed={storageMode === 'cloud'}
									disabled={captureBusy}
									onclick={() => chooseStorage('cloud')}>{m.common_openpost_cloud()}</Button
								>
								<Button
									size="sm"
									variant="ghost"
									class={storageMode === 'local'
										? 'bg-navigation-active text-navigation-active-foreground hover:bg-navigation-active'
										: ''}
									aria-pressed={storageMode === 'local'}
									disabled={captureBusy}
									onclick={() => chooseStorage('local')}>{m.common_this_device()}</Button
								>
							</div>
						</div>
					{/if}
					{#if includeScreen || includeCamera}
						<div class="grid gap-3 pt-2 sm:grid-cols-3">
							<div class="flex flex-col gap-1 text-xs">
								<span>{m.video_editor_export_resolution()}</span>
								<AppSelect
									value={videoResolution}
									ariaLabel={m.video_editor_export_resolution()}
									options={[
										{ value: '720p', label: '1280 × 720' },
										{ value: '1080p', label: '1920 × 1080' },
										{ value: '2160p', label: '3840 × 2160' }
									]}
									onValueChange={setVideoResolution}
									class="h-11"
								/>
							</div>
							<div class="flex flex-col gap-1 text-xs">
								<span>{m.video_editor_media_info_frame_rate()}</span>
								<AppSelect
									value={videoFrameRate}
									ariaLabel={m.video_editor_media_info_frame_rate()}
									options={[
										{ value: '24', label: '24 fps' },
										{ value: '30', label: '30 fps' },
										{ value: '60', label: '60 fps' }
									]}
									onValueChange={(value) => {
										videoFrameRate = value;
										recorderPreferences.set('videoFrameRate', selectedFrameRate());
									}}
									class="h-11"
								/>
							</div>
							{#if includeCamera}
								<div class="flex flex-col gap-1 text-xs">
									<span>{m.video_editor_record_camera_facing()}</span>
									<AppSelect
										value={cameraFacingMode}
										ariaLabel={m.video_editor_record_camera_facing()}
										options={[
											{ value: 'default', label: m.record_device_default() },
											{ value: 'user', label: m.video_editor_record_camera_front() },
											{ value: 'environment', label: m.video_editor_record_camera_back() }
										]}
										onValueChange={setCameraFacingMode}
										class="h-11"
									/>
								</div>
							{/if}
						</div>
					{/if}

					{#if includeScreen}
						<label class="flex min-h-11 items-center gap-1.5 text-sm">
							<Checkbox
								bind:checked={includeSystemAudio}
								onCheckedChange={(checked) =>
									recorderPreferences.set('includeSystemAudio', checked === true)}
							/>
							{m.record_system_audio()}
						</label>
					{/if}

					<div class="grid gap-3 sm:grid-cols-2">
						<div class="flex flex-col gap-1 text-xs">
							<span>{m.common_countdown()}</span>
							<AppSelect
								value={countdown}
								ariaLabel={m.common_countdown()}
								options={[
									{ value: '0', label: m.video_editor_record_countdown_off() },
									{
										value: '3',
										label: m.video_editor_record_seconds({ seconds: 3 })
									},
									{
										value: '5',
										label: m.video_editor_record_seconds({ seconds: 5 })
									},
									{
										value: '10',
										label: m.video_editor_record_seconds({ seconds: 10 })
									}
								]}
								onValueChange={(value) => {
									countdown = value;
									recorderPreferences.set(
										'countdownSeconds',
										value === '10' ? 10 : value === '5' ? 5 : value === '3' ? 3 : 0
									);
								}}
								class="h-11"
							/>
						</div>
						<div class="flex flex-col gap-1 text-xs">
							<span>{m.video_editor_record_planned()}</span>
							<AppSelect
								value={plannedMinutes}
								ariaLabel={m.video_editor_record_planned()}
								options={[
									{
										value: '2',
										label: m.common_minutes({ minutes: 2 })
									},
									{
										value: '5',
										label: m.common_minutes({ minutes: 5 })
									},
									{
										value: '15',
										label: m.common_minutes({ minutes: 15 })
									},
									{
										value: '30',
										label: m.common_minutes({ minutes: 30 })
									}
								]}
								onValueChange={(value) => {
									plannedMinutes = value;
									recorderPreferences.set(
										'plannedMinutes',
										value === '30' ? 30 : value === '15' ? 15 : value === '2' ? 2 : 5
									);
								}}
								class="h-11"
							/>
						</div>
					</div>
					{#if hasSelection}
						<p class="text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_record_estimate({ size: plannedEstimate })}
						</p>
					{/if}
				</Disclosure>
			</fieldset>

			<Tip label={hasSelection ? '' : m.video_editor_recording_select_source()}>
				{#snippet trigger(props)}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span {...props} class="mx-auto inline-flex" tabindex={hasSelection ? undefined : 0}>
						<Button class="min-h-11 min-w-36" disabled={!hasSelection} onclick={handleStart}>
							{m.common_start_recording()}
						</Button>
					</span>
				{/snippet}
			</Tip>
		{:else if isRequesting || isCountdown}
			<div class="flex justify-center">
				<Button variant="ghost" class="min-h-11" onclick={handleCancel}>
					{m.common_cancel()}
				</Button>
			</div>
		{:else if !handoffBusy}
			<div class="space-y-3 rounded-lg border border-[var(--video-editor-border)] p-3">
				<div class="grid gap-2 text-xs">
					{#if includeScreen}
						<div class="flex justify-between rounded bg-[var(--video-editor-control)] px-2 py-1.5">
							<span>{m.record_source_screen()}</span><span class="font-mono tabular-nums"
								>{m.video_editor_recording_chunks({
									count: recorder.counters.screen.chunks
								})} · {formatBytes(recorder.counters.screen.bytes)}</span
							>
						</div>
					{/if}

					{#if includeMic}
						<div class="flex flex-wrap gap-x-5 gap-y-2 text-sm">
							<label class="flex min-h-11 items-center gap-2">
								<Checkbox
									bind:checked={noiseSuppression}
									onCheckedChange={(checked) =>
										recorderPreferences.set('noiseSuppression', checked === true)}
								/>
								<span>{m.video_editor_voiceover_noise_suppression()}</span>
							</label>
							<label class="flex min-h-11 items-center gap-2">
								<Checkbox
									bind:checked={autoGainControl}
									onCheckedChange={(checked) =>
										recorderPreferences.set('autoGainControl', checked === true)}
								/>
								<span>{m.video_editor_voiceover_auto_gain()}</span>
							</label>
						</div>
					{/if}
					{#if includeCamera}
						<div class="flex justify-between rounded bg-[var(--video-editor-control)] px-2 py-1.5">
							<span>{m.common_camera()}</span><span class="font-mono tabular-nums"
								>{m.video_editor_recording_chunks({
									count: recorder.counters.camera.chunks
								})} · {formatBytes(recorder.counters.camera.bytes)}</span
							>
						</div>
					{/if}
					{#if includeMic}
						<div
							class="flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--video-editor-control)] px-2 py-1.5"
						>
							<span>{m.common_microphone()}</span>
							<div class="flex items-center gap-2">
								<div
									role="meter"
									data-editor-protected="input-meter"
									aria-label={m.video_editor_voiceover_input_level()}
									aria-valuemin="0"
									aria-valuemax="100"
									aria-valuenow={micMeterWidth}
									aria-valuetext={`${micMeterWidth}%`}
									class="h-1.5 w-20 overflow-hidden rounded-full bg-white/10"
								>
									<div
										class="h-full rounded-full transition-[width,background-color] duration-75 {micMeterWidth >
										85
											? 'bg-red-400'
											: 'bg-emerald-400'}"
										style:width={`${micMeterWidth}%`}
									></div>
								</div>
								{#if !includeScreen && !includeCamera}
									<span class="font-mono tabular-nums"
										>{m.video_editor_recording_chunks({
											count: recorder.counters.microphone.chunks
										})} · {formatBytes(recorder.counters.microphone.bytes)}</span
									>
								{/if}
							</div>
						</div>
					{/if}
				</div>
				<div class="flex flex-wrap justify-center gap-2">
					<Button
						variant="destructive"
						class="min-h-11 min-w-32"
						disabled={isStopping}
						onclick={handleStop}>{isStopping ? m.common_loading() : m.record_stop_save()}</Button
					>
					<Button variant="ghost" class="min-h-11" onclick={handleCancel}
						>{m.common_cancel()}</Button
					>
				</div>
			</div>
		{/if}
	</main>
</div>
