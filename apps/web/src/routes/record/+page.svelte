<!--
	Recorder: a live stage of what will be recorded, the three sources under it,
	and one button. The preview streams become the recording's own streams.
-->
<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { beforeNavigate, goto } from '$app/navigation';
	import { m } from '#lib/paraglide/messages.js';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import StudioToolHeader from '#lib/components/studio-tool-header.svelte';
	import { Disclosure } from '#lib/components/editor-density/index.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { ownPath } from '#lib/leave-app.ts';
	import {
		cloudCreationBlock,
		CloudCreationDenied,
		refreshAfterDenial
	} from '#lib/cloud-creation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import {
		recorderCloudRepository,
		saveRecorderArtifactsToCloud
	} from '#lib/video-editor/cloud/cloud-recording.ts';
	import { detectRecordingCapabilities } from '#lib/video-editor/recorder/capture-capabilities.ts';
	import { recorderErrorMessage } from '#lib/video-editor/recorder/error-message.ts';
	import { permissionHelp } from '#lib/video-editor/recorder/permission-help.ts';
	import { recordingExtension } from '#lib/video-editor/recorder/record-mime.ts';
	import {
		deviceAllowed,
		RecorderPreflight
	} from '#lib/video-editor/recorder/recorder-preflight.svelte.ts';
	import { recorderPreferences } from '#lib/video-editor/recorder/recorder-preferences.svelte.ts';
	import {
		ScreenCaptureRecorder,
		estimateBytesPerMinute,
		formatBytes,
		listRecorderDevices,
		preferredVideoConstraints,
		type CaptureArtifact,
		type RecorderKind,
		type RecorderStartOptions
	} from '#lib/video-editor/recorder/recorder.svelte.ts';
	import SourceTile from '#lib/video-editor/recorder/source-tile.svelte';
	import RecorderHidePanel from '#lib/video-editor/recorder/recorder-hide-panel.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	interface RecordedFile {
		artifact: CaptureArtifact;
		url: string;
		name: string;
	}
	type Finished =
		| { place: 'cloud'; projectId: string; name: string; poster: string }
		| { place: 'local'; files: RecordedFile[]; poster: string };

	const recorder = new ScreenCaptureRecorder();
	const preflight = new RecorderPreflight();
	const capabilities = detectRecordingCapabilities();
	const saved = untrack(() => recorderPreferences.value);

	let cameras = $state<MediaDeviceInfo[]>([]);
	let microphones = $state<MediaDeviceInfo[]>([]);
	// Phones cannot share their screen, so they start with the camera.
	let includeScreen = $state(saved.includeScreen && capabilities.hasDisplayMedia);
	let includeCamera = $state(
		capabilities.hasUserMedia && (saved.includeCamera || !capabilities.hasDisplayMedia)
	);
	let includeMic = $state(saved.includeMicrophone && capabilities.hasUserMedia);
	let includeSystemAudio = $state(saved.includeSystemAudio);
	let cameraId = $state(saved.cameraDeviceId);
	let micId = $state(saved.microphoneDeviceId);
	let countdown = $state(saved.countdownSeconds);
	let videoResolution = $state(saved.videoResolution);
	let videoFrameRate = $state(saved.videoFrameRate);
	let cameraFacingMode = $state(saved.cameraFacingMode);
	let noiseSuppression = $state(saved.noiseSuppression);
	let autoGainControl = $state(saved.autoGainControl);
	let storageChoice = $state<'cloud' | 'local' | null>(null);

	let finished = $state.raw<Finished | null>(null);
	let hidingRecording = $state(false);
	/** Recordings kept on this device: found after a closed tab, or after a failed save. */
	let unsaved = $state.raw<RecordedFile[]>([]);
	let savingBytes = $state<number | null>(null);
	let failure = $state('');
	let starts = $state(0);
	let discardOpen = $state(false);
	let leaveFor: URL | null = null;
	let stage = $state<HTMLElement | null>(null);

	const cloudWorkspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	let cloudDenied = $state.raw<CloudCreationDenied>();
	const cloudBlock = $derived(cloudCreationBlock(workspaceCtx.currentWorkspace, cloudDenied));
	const cloudRepository = $derived(
		cloudWorkspaceId && !cloudBlock ? recorderCloudRepository(cloudWorkspaceId) : null
	);
	const storage = $derived(cloudRepository ? (storageChoice ?? 'cloud') : 'local');

	const selection = $derived({
		screen: includeScreen,
		camera: includeCamera,
		microphone: includeMic
	});
	const hasSelection = $derived(includeScreen || includeCamera || includeMic);
	const options = $derived<RecorderStartOptions>({
		cameraDeviceId: cameraId || null,
		microphoneDeviceId: micId || null,
		includeSystemAudio,
		countdownSeconds: countdown,
		videoResolution,
		videoFrameRate,
		cameraFacingMode,
		noiseSuppression,
		autoGainControl
	});

	const saving = $derived(savingBytes !== null || recorder.status === 'stopping');
	const recording = $derived(recorder.status === 'recording');
	const counting = $derived(recorder.status === 'countdown');
	const starting = $derived(recorder.status === 'requesting' || starts > 0);
	const settingUp = $derived(!recording && !counting && !starting && !saving && !finished);

	const screenStream = $derived(recorder.screenStream ?? preflight.streams.screen);
	const cameraStream = $derived(recorder.cameraStream ?? preflight.streams.camera);
	const micLevel = $derived(recording || counting ? recorder.micLevel : preflight.micLevel);
	const elapsed = $derived.by(() => {
		const seconds = Math.floor(recorder.elapsedMs / 1000);
		return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	});
	const recordedBytes = $derived(
		recorder.counters.screen.bytes +
			recorder.counters.camera.bytes +
			recorder.counters.microphone.bytes
	);
	const perMinute = $derived(
		formatBytes(
			estimateBytesPerMinute(selection, { videoResolution, videoFrameRate, includeSystemAudio })
		)
	);

	function sourceLabel(kind: RecorderKind): string {
		if (kind === 'screen') return m.record_source_screen();
		if (kind === 'camera') return m.common_camera();
		return m.common_microphone();
	}

	function problem(kind: RecorderKind): string {
		switch (preflight.states[kind]) {
			case 'blocked':
				return permissionHelp('site');
			case 'blocked-by-system':
				return permissionHelp('system');
			case 'missing':
				return m.video_editor_recording_error_device_missing();
			case 'busy':
				return m.video_editor_recording_error_device_busy();
			case 'failed':
				return m.video_editor_recording_error_start();
			default:
				return '';
		}
	}

	const showStream = (stream: MediaStream) => (video: HTMLVideoElement) => {
		video.srcObject = stream;
		void video.play().catch(() => undefined);
		return () => (video.srcObject = null);
	};

	function recordedFile(artifact: CaptureArtifact): RecordedFile {
		const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
		const extension = recordingExtension(artifact.mimeType || artifact.blob.type);
		return {
			artifact,
			url: URL.createObjectURL(artifact.blob),
			name: `recording-${artifact.kind}-${stamp}.${extension}`
		};
	}

	function release(files: readonly RecordedFile[]): void {
		for (const file of files) URL.revokeObjectURL(file.url);
	}

	async function refreshDevices(): Promise<void> {
		try {
			({ cameras, microphones } = await listRecorderDevices());
		} catch {
			cameras = [];
			microphones = [];
		}
		// Device names stay hidden until access is granted, so an empty list proves nothing.
		if (cameraId && cameras.length > 0 && !cameras.some((d) => d.deviceId === cameraId)) {
			cameraId = '';
			recorderPreferences.set('cameraDeviceId', '');
		}
		if (micId && microphones.length > 0 && !microphones.some((d) => d.deviceId === micId)) {
			micId = '';
			recorderPreferences.set('microphoneDeviceId', '');
		}
	}

	async function openSource(kind: RecorderKind): Promise<boolean> {
		const live = await preflight.open(kind, options);
		if (live && kind !== 'screen') void refreshDevices();
		return live;
	}

	/** Opens what the browser already allows, so arriving here never raises a prompt. */
	async function openAllowed(): Promise<void> {
		const wanted = [
			...(includeCamera ? (['camera'] as const) : []),
			...(includeMic ? (['microphone'] as const) : [])
		];
		await Promise.all(
			wanted.map(async (kind) => {
				if (!(await deviceAllowed(kind)) || !mounted || !settingUp) return;
				if (selection[kind] && preflight.states[kind] === 'off') await openSource(kind);
			})
		);
	}

	function toggle(kind: RecorderKind, on: boolean): void {
		if (kind === 'screen') {
			includeScreen = on;
			recorderPreferences.set('includeScreen', on);
		} else if (kind === 'camera') {
			includeCamera = on;
			recorderPreferences.set('includeCamera', on);
		} else {
			includeMic = on;
			recorderPreferences.set('includeMicrophone', on);
		}
		if (!on) preflight.close(kind);
		else if (kind !== 'screen') void openSource(kind);
	}

	function reopen(kind: 'camera' | 'microphone'): void {
		if (preflight.states[kind] !== 'off') void openSource(kind);
	}

	function qualityChanged(): void {
		const constraints = preferredVideoConstraints(options);
		for (const stream of [preflight.streams.screen, preflight.streams.camera]) {
			for (const track of stream?.getVideoTracks() ?? []) {
				void track.applyConstraints(constraints).catch(() => undefined);
			}
		}
	}

	function setSystemAudio(on: boolean): void {
		includeSystemAudio = on;
		recorderPreferences.set('includeSystemAudio', on);
		const screen = preflight.streams.screen;
		if (!screen) return;
		// Sound joins only through the picker, but it can leave at any time.
		if (on) return preflight.close('screen');
		for (const track of screen.getAudioTracks()) {
			track.stop();
			screen.removeTrack(track);
		}
		preflight.streams = { ...preflight.streams };
	}

	let mounted = false;
	onMount(() => {
		mounted = true;
		void refreshDevices();
		void openAllowed();
		void recorder
			.loadRecoverableArtifacts()
			.then((artifacts) => {
				if (mounted) unsaved = artifacts.map(recordedFile);
			})
			.catch(() => undefined);
		const changed = () => void refreshDevices();
		navigator.mediaDevices?.addEventListener?.('devicechange', changed);
		return () => {
			mounted = false;
			navigator.mediaDevices?.removeEventListener?.('devicechange', changed);
			preflight.closeAll();
			dismissFinished();
			release(unsaved);
			queueMicrotask(() => void recorder.cancel());
		};
	});

	/** The browser's own "Stop sharing" button and a full disk also end a recording. */
	$effect(() => {
		if (recorder.status === 'stopping' && savingBytes === null) untrack(() => void finish());
	});

	/** The latest picture on stage, so the finished recording is recognisable. */
	let still = '';
	function takeStill(): void {
		const video = stage?.querySelector<HTMLVideoElement>('video');
		if (!video?.videoWidth) return;
		const canvas = document.createElement('canvas');
		canvas.width = Math.min(1280, video.videoWidth);
		canvas.height = Math.round((canvas.width * video.videoHeight) / video.videoWidth);
		try {
			canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
			still = canvas.toDataURL('image/jpeg', 0.8);
		} catch {
			// A finished recording without its picture is still saved.
		}
	}
	// A share the browser ends leaves a black frame, so keep one from while it was live.
	$effect(() => {
		if (!recording) return;
		still = '';
		const first = setTimeout(takeStill, 400);
		const timer = setInterval(takeStill, 5000);
		return () => {
			clearTimeout(first);
			clearInterval(timer);
		};
	});

	async function start(): Promise<void> {
		if (!hasSelection || starting || saving) return;
		failure = '';
		starts += 1;
		try {
			// The screen picker must follow the press closely. Only a source that failed before goes
			// ahead of it, so nobody picks a screen for a recording that cannot start.
			const order = (['screen', 'camera', 'microphone'] as const).toSorted(
				(a, b) => Number(Boolean(problem(b))) - Number(Boolean(problem(a)))
			);
			for (const kind of order) {
				if (selection[kind] && !preflight.streams[kind] && !(await openSource(kind))) return;
			}
			if (!mounted) return;
			await recorder.startWithSelection(selection, { ...options, streams: preflight.take() });
		} catch {
			if (!mounted) return;
			if (recorder.error) failure = recorderErrorMessage(recorder.error);
			void openAllowed();
		} finally {
			starts -= 1;
		}
	}

	async function saveToCloud(artifacts: CaptureArtifact[], picture: string): Promise<void> {
		if (!cloudRepository) throw new Error(m.video_editor_recording_failed());
		const project = await saveRecorderArtifactsToCloud(cloudRepository, artifacts);
		await recorder.discardArtifacts(artifacts);
		finished = {
			place: 'cloud',
			projectId: project.projectId,
			name: project.name,
			poster: picture
		};
	}

	function download(files: readonly RecordedFile[]): void {
		for (const file of files) {
			const anchor = document.createElement('a');
			anchor.href = file.url;
			anchor.download = file.name;
			anchor.click();
		}
	}

	async function finish(): Promise<void> {
		if (savingBytes !== null) return;
		const place = storage;
		if (recorder.status === 'recording') takeStill();
		const picture = still;
		savingBytes = recordedBytes;
		failure = '';
		let artifacts: CaptureArtifact[] = [];
		try {
			artifacts = await recorder.stop();
			if (recorder.error) failure = recorderErrorMessage(recorder.error);
			if (artifacts.length === 0) return;
			savingBytes = artifacts.reduce((total, artifact) => total + artifact.sizeBytes, 0);
			if (place === 'cloud') {
				try {
					await saveToCloud(artifacts, picture);
					return;
				} catch (cause) {
					// The recording is downloaded instead, as it is for anyone without a workspace.
					if (!(cause instanceof CloudCreationDenied)) throw cause;
					cloudDenied = cause;
					refreshAfterDenial(cause);
				}
			}
			const files = artifacts.map(recordedFile);
			download(files);
			finished = { place: 'local', files, poster: picture };
		} catch (cause) {
			failure = toUserMessage(cause, m.video_editor_recording_failed());
			unsaved = [...unsaved, ...artifacts.map(recordedFile)];
		} finally {
			savingBytes = null;
		}
	}

	async function saveUnsaved(): Promise<void> {
		if (savingBytes !== null) return;
		const files = unsaved;
		savingBytes = files.reduce((total, file) => total + file.artifact.sizeBytes, 0);
		failure = '';
		try {
			await saveToCloud(
				files.map((file) => file.artifact),
				''
			);
			preflight.closeAll();
			unsaved = [];
			release(files);
		} catch (cause) {
			if (cause instanceof CloudCreationDenied) {
				cloudDenied = cause;
				refreshAfterDenial(cause);
				return;
			}
			failure = toUserMessage(cause, m.video_editor_recording_failed());
		} finally {
			savingBytes = null;
		}
	}

	async function removeUnsaved(): Promise<void> {
		const files = unsaved;
		unsaved = [];
		release(files);
		await recorder.discardArtifacts(files.map((file) => file.artifact));
	}

	/** A downloaded recording keeps its copy here until the person moves on. */
	function dismissFinished(): void {
		hidingRecording = false;
		if (finished?.place === 'local') {
			release(finished.files);
			void recorder
				.discardArtifacts(finished.files.map((file) => file.artifact))
				.catch(() => undefined);
		}
		finished = null;
	}

	function recordAgain(): void {
		dismissFinished();
		failure = '';
		void openAllowed();
	}

	async function cancelStart(): Promise<void> {
		await recorder.cancel();
		void openAllowed();
	}

	async function discard(): Promise<{ ok: true }> {
		await recorder.cancel();
		const target = leaveFor;
		leaveFor = null;
		if (target) await goto(ownPath(target));
		else void openAllowed();
		return { ok: true };
	}

	beforeNavigate((navigation) => {
		if (!recording && !saving) return;
		navigation.cancel();
		if (navigation.willUnload || !navigation.to) return;
		if (saving) {
			showToast(m.record_saving({ size: formatBytes(savingBytes ?? 0) }), 'info');
			return;
		}
		leaveFor = navigation.to.url;
		discardOpen = true;
	});
	$effect(() => {
		if (!discardOpen) leaveFor = null;
	});

	function keydown(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || !counting || event.defaultPrevented || event.isComposing) return;
		event.preventDefault();
		void cancelStart();
	}
</script>

<!-- The clock is in the tab title because people record in another tab or window. -->
<svelte:head>
	<title>
		{recording ? `● ${elapsed} · ` : ''}{m.record_title()} · {appBranding.profile.display_name}
	</title>
</svelte:head>
<svelte:window onkeydown={keydown} />

{#snippet choice(
	label: string,
	value: string,
	items: { value: string; label: string }[],
	onchange: (value: string) => void
)}
	<div class="flex min-w-0 flex-col gap-1.5 text-xs">
		<span class="text-muted-foreground">{label}</span>
		<AppSelect {value} ariaLabel={label} options={items} onValueChange={onchange} class="w-full" />
	</div>
{/snippet}

{#snippet option(label: string, checked: boolean, onchange: (checked: boolean) => void)}
	<label class="flex min-h-9 items-center gap-2 text-sm [@media(pointer:coarse)]:min-h-11">
		<Checkbox {checked} onCheckedChange={(next) => onchange(next === true)} />
		{label}
	</label>
{/snippet}

{#snippet allow(kind: 'camera' | 'microphone')}
	<Button
		variant="outline"
		class="w-full"
		disabled={preflight.states[kind] === 'asking'}
		onclick={() => openSource(kind)}
	>
		{m.video_editor_convert_allow()}
	</Button>
{/snippet}

{#snippet level(className: string)}
	{@const clampedLevel = Number.isFinite(micLevel) ? Math.min(1, Math.max(0, micLevel)) : 0}
	{@const percent = Math.round(clampedLevel * 100)}
	<div
		role="meter"
		data-editor-protected="input-meter"
		aria-label={m.video_editor_voiceover_input_level()}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={percent}
		aria-valuetext={`${percent}%`}
		class={['h-1.5 overflow-hidden rounded-full bg-muted', className]}
	>
		<span class="sr-only">{percent}%</span>
		<div
			class={[
				'h-full origin-left rounded-full transition-transform duration-75 motion-reduce:transition-none',
				percent > 85 ? 'bg-destructive' : 'bg-success'
			]}
			style:transform={`scaleX(${clampedLevel})`}
		></div>
	</div>
{/snippet}

<div dir="ltr" class="video-editor-theme flex min-h-dvh flex-col bg-background text-foreground">
	<StudioToolHeader tool={m.record_title()} />

	<main
		class="mx-auto flex w-full max-w-[max(20rem,min(64rem,calc((100dvh-20.5rem)*16/9)))] flex-1 flex-col gap-4 p-4 sm:py-6"
	>
		{#if unsaved.length > 0 && settingUp}
			<InlineNotice message={m.record_unsaved()}>
				{#snippet actions()}
					{#if cloudRepository}
						<Button size="sm" onclick={saveUnsaved}>{m.common_save_to_openpost()}</Button>
					{/if}
					<Button size="sm" variant="outline" onclick={() => download(unsaved)}>
						{m.common_download()}
					</Button>
					<Button size="sm" variant="ghost" onclick={removeUnsaved}>{m.common_remove()}</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if failure}<InlineNotice tone="error" message={failure} />{/if}
		{#if cloudBlock && (settingUp || finished)}
			{@const canChoosePlan =
				cloudBlock === 'plan' && workspaceCtx.currentWorkspace?.organization_role !== 'member'}
			{#snippet choosePlan()}
				<Button
					size="sm"
					class="pointer-coarse:min-h-11"
					variant="outline"
					href={resolveAppPath('/checkout?redirect=%2Frecord')}
				>
					{m.settings_choose_plan()}
				</Button>
			{/snippet}
			<InlineNotice
				size="compact"
				message={cloudBlock === 'plan'
					? m.video_editor_cloud_plan_required()
					: m.video_editor_cloud_edit_required()}
				actions={canChoosePlan ? choosePlan : undefined}
			/>
		{/if}

		{#if finished && hidingRecording && finished.place === 'local' && finished.files[0]?.artifact.kind !== 'microphone'}
			{@const primaryFile = finished.files[0]!}
			<RecorderHidePanel
				videoUrl={primaryFile.url}
				blob={primaryFile.artifact.blob}
				fileName={primaryFile.name}
				onclose={() => {
					hidingRecording = false;
				}}
			/>
		{:else}
			<section
				bind:this={stage}
				class={[
					'editor-protected-surface relative grid shrink-0 place-items-center overflow-hidden rounded-xl',
					screenStream || cameraStream || finished?.poster
						? 'bg-black text-white'
						: 'bg-muted text-foreground',
					includeCamera && !includeScreen ? 'aspect-[4/5] sm:aspect-video' : 'aspect-video'
				]}
				data-editor-protected="capture-preview"
				aria-label={m.compose_preview()}
			>
				{#if finished}
					{#if finished.place === 'local' && finished.files[0]?.artifact.kind !== 'microphone'}
						<!-- svelte-ignore a11y_media_has_caption -->
						<video
							src={finished.files[0]?.url}
							poster={finished.poster || undefined}
							controls
							playsinline
							class="absolute inset-0 size-full object-contain"
						></video>
					{:else if finished.poster}
						<img src={finished.poster} alt="" class="absolute inset-0 size-full object-contain" />
					{:else}
						<ThemeIcon role="check" class="size-8 text-muted-foreground" />
					{/if}
				{:else}
					{#if screenStream}
						{#key screenStream}
							<!-- svelte-ignore a11y_media_has_caption -->
							<video
								{@attach showStream(screenStream)}
								class="absolute inset-0 size-full object-contain"
								playsinline
								muted
							></video>
						{/key}
					{:else if includeScreen && settingUp}
						<div class="flex flex-col items-center gap-3 p-4 text-center">
							<Button
								variant="outline"
								disabled={preflight.states.screen === 'asking'}
								onclick={() => openSource('screen')}
							>
								<ThemeIcon role="devices" class="size-4" />{m.record_choose_screen()}
							</Button>
							<p class="text-xs text-muted-foreground">{m.record_choose_screen_hint()}</p>
						</div>
					{/if}
					{#if cameraStream}
						{#key cameraStream}
							<!-- People expect their own picture mirrored. The recording is not. -->
							<!-- svelte-ignore a11y_media_has_caption -->
							<video
								{@attach showStream(cameraStream)}
								class={[
									'-scale-x-100 object-cover',
									includeScreen
										? 'absolute end-3 bottom-3 aspect-square w-1/5 min-w-16 rounded-xl shadow-lg ring-1 ring-[var(--video-editor-overlay-border)]'
										: 'absolute inset-0 size-full'
								]}
								playsinline
								muted
							></video>
						{/key}
					{/if}
					{#if !includeScreen && !cameraStream}
						{#if includeCamera && settingUp && preflight.states.camera !== 'asking' && !problem('camera')}
							<Button variant="outline" onclick={() => openSource('camera')}>
								<ThemeIcon role="camera" class="size-4" />{m.video_editor_convert_allow()}
							</Button>
						{:else if includeMic && !includeCamera}
							<div class="grid size-24 place-items-center rounded-full" aria-hidden="true">
								<span
									class="col-start-1 row-start-1 size-16 rounded-full bg-foreground/10 transition-transform duration-75 motion-reduce:transition-none"
									style:transform={`scale(${1 + micLevel * 0.5})`}
								></span>
								<span class="col-start-1 row-start-1">
									<ProtectedIcon icon="editor-voiceover" class="size-6" />
								</span>
							</div>
						{:else if !hasSelection}
							<p class="p-4 text-sm text-muted-foreground">
								{m.video_editor_recording_select_source()}
							</p>
						{/if}
					{/if}
				{/if}

				{#if counting}
					<div
						class="absolute inset-0 grid place-items-center bg-[color-mix(in_oklch,var(--video-editor-canvas)_60%,transparent)] text-[var(--video-editor-overlay-text)]"
						role="status"
						aria-label={m.video_editor_record_countdown_active({
							seconds: recorder.countdownRemaining ?? 0
						})}
					>
						{#key recorder.countdownRemaining}
							<span class="count text-8xl font-semibold tabular-nums" aria-hidden="true">
								{recorder.countdownRemaining}
							</span>
						{/key}
					</div>
				{:else if saving}
					<div
						class="absolute inset-0 grid place-items-center bg-[color-mix(in_oklch,var(--video-editor-canvas)_72%,transparent)] p-4 text-center text-sm text-[var(--video-editor-overlay-text)]"
						role="status"
					>
						<span class="flex items-center gap-2">
							<ProtectedIcon
								icon="loading"
								class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
							/>
							{m.record_saving({ size: formatBytes(savingBytes ?? recordedBytes) })}
						</span>
					</div>
				{/if}
			</section>
		{/if}

		{#if finished}
			<div class="flex flex-wrap items-center justify-between gap-3" role="status">
				<div class="min-w-0">
					<p class="text-base font-semibold">
						{finished.place === 'cloud' ? m.video_editor_saved_cloud() : m.record_saved()}
					</p>
					<p class="mt-0.5 text-sm wrap-anywhere text-muted-foreground">
						{finished.place === 'cloud'
							? finished.name
							: finished.files
									.map(
										(file) =>
											`${sourceLabel(file.artifact.kind)} · ${formatBytes(file.artifact.sizeBytes)}`
									)
									.join(', ')}
					</p>
				</div>
				<div class="flex flex-wrap gap-2">
					<Button variant="outline" onclick={recordAgain}>{m.record_again()}</Button>
					{#if finished.place === 'cloud'}
						<Button
							variant="outline"
							href={resolveAppPath(
								`/video-editor/${finished.projectId}?storage=cloud&workspace=edit&tool=hide`
							)}
						>
							{m.motion_hide_area()}
						</Button>
						<Button
							href={resolveAppPath(
								`/video-editor/${finished.projectId}?storage=cloud&workspace=edit`
							)}
						>
							{m.editors_open_video()}
						</Button>
					{:else}
						{@const files = finished.files}
						{#if files[0]?.artifact.kind !== 'microphone' && !hidingRecording}
							<Button
								variant="outline"
								onclick={() => {
									hidingRecording = true;
								}}
							>
								{m.motion_hide_area()}
							</Button>
						{/if}
						<Button variant="outline" onclick={() => download(files)}>
							<ThemeIcon role="download" class="size-4" />{m.common_download()}
						</Button>
					{/if}
				</div>
			</div>
		{:else if recording}
			<div class="flex flex-wrap items-center justify-between gap-3">
				<div class="flex min-w-0 items-center gap-4">
					<span class="flex items-center gap-2.5 text-2xl font-semibold tabular-nums">
						<span class="size-2.5 rounded-full bg-destructive" aria-hidden="true"></span>
						<span role="timer">{elapsed}</span>
					</span>
					{#if includeMic}{@render level('w-20')}{/if}
					{#if recordedBytes > 0}
						<span class="text-sm text-muted-foreground tabular-nums">
							{formatBytes(recordedBytes)}
						</span>
					{/if}
				</div>
				<div class="flex gap-2">
					<Button variant="ghost" onclick={() => (discardOpen = true)}>
						{m.settings_backup_discard()}
					</Button>
					<Button onclick={finish}>
						<ProtectedIcon icon="editor-stop" class="size-4" />{m.record_stop_save()}
					</Button>
				</div>
			</div>
		{:else if counting}
			<div class="flex justify-center">
				<Button variant="outline" onclick={cancelStart}>{m.common_cancel()}</Button>
			</div>
		{:else if !saving}
			<fieldset
				disabled={starting}
				class="grid min-w-0 divide-y rounded-xl border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0"
			>
				<legend class="sr-only">{m.record_source_label()}</legend>
				<SourceTile
					label={m.record_source_screen()}
					checked={includeScreen}
					disabled={!capabilities.hasDisplayMedia}
					problem={capabilities.hasDisplayMedia
						? problem('screen')
						: m.video_editor_record_display_unsupported()}
					onchange={(on) => toggle('screen', on)}
				>
					{#snippet icon()}<ThemeIcon role="devices" />{/snippet}
					{#snippet recover()}
						{#if capabilities.hasDisplayMedia}
							<Button size="sm" variant="outline" onclick={() => openSource('screen')}>
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
					{#if preflight.streams.screen}
						<div class="flex items-center justify-between gap-2">
							<span class="min-w-0 text-xs text-muted-foreground">
								{preflight.streams.screen.getAudioTracks().length > 0
									? m.record_sharing_with_sound()
									: m.record_sharing_silent()}
							</span>
							<Button size="sm" variant="outline" onclick={() => openSource('screen')}>
								{m.purchase_choice_change()}
							</Button>
						</div>
					{/if}
				</SourceTile>
				<SourceTile
					label={m.common_camera()}
					checked={includeCamera}
					disabled={!capabilities.hasUserMedia}
					problem={capabilities.hasUserMedia ? problem('camera') : m.camera_unavailable()}
					onchange={(on) => toggle('camera', on)}
				>
					{#snippet icon()}<ThemeIcon role="camera" />{/snippet}
					{#snippet recover()}
						{#if capabilities.hasUserMedia}
							<Button size="sm" variant="outline" onclick={() => openSource('camera')}>
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
					{#if preflight.states.camera === 'off' || preflight.states.camera === 'asking'}
						{@render allow('camera')}
					{:else}
						<AppSelect
							value={cameraId}
							ariaLabel={m.common_camera()}
							options={[
								{ value: '', label: m.record_device_default() },
								...cameras.map((device, index) => ({
									value: device.deviceId,
									label: device.label || m.camera_number({ number: index + 1 })
								}))
							]}
							onValueChange={(value) => {
								cameraId = value;
								recorderPreferences.set('cameraDeviceId', value);
								reopen('camera');
							}}
							class="w-full"
						/>
					{/if}
				</SourceTile>
				<SourceTile
					label={m.common_microphone()}
					checked={includeMic}
					disabled={!capabilities.hasUserMedia}
					problem={capabilities.hasUserMedia
						? problem('microphone')
						: m.video_editor_voiceover_error_unsupported()}
					onchange={(on) => toggle('microphone', on)}
				>
					{#snippet icon()}<ProtectedIcon icon="editor-voiceover" />{/snippet}
					{#snippet recover()}
						{#if capabilities.hasUserMedia}
							<Button size="sm" variant="outline" onclick={() => openSource('microphone')}>
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
					{#if preflight.states.microphone === 'off' || preflight.states.microphone === 'asking'}
						{@render allow('microphone')}
					{:else}
						<AppSelect
							value={micId}
							ariaLabel={m.common_microphone()}
							options={[
								{ value: '', label: m.record_device_default() },
								...microphones.map((device, index) => ({
									value: device.deviceId,
									label: device.label || m.video_editor_voiceover_mic_number({ number: index + 1 })
								}))
							]}
							onValueChange={(value) => {
								micId = value;
								recorderPreferences.set('microphoneDeviceId', value);
								reopen('microphone');
							}}
							class="w-full"
						/>
						{@render level('w-full')}
						{#if preflight.micSilent}
							<p role="status" class="text-xs text-muted-foreground">{m.record_mic_silent()}</p>
						{/if}
					{/if}
				</SourceTile>
			</fieldset>

			<div class="flex flex-wrap items-center justify-between gap-3">
				<p class="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">
					{storage === 'cloud' ? m.record_next_cloud() : m.record_next_local()}
				</p>
				<Button
					class="w-full sm:w-auto"
					size="lg"
					disabled={!hasSelection || starting}
					onclick={start}
				>
					<ProtectedIcon icon="editor-record" class="size-4" />{m.common_start_recording()}
				</Button>
			</div>

			<Disclosure label={m.common_more_options()} class="border-b-0 first:border-t-0">
				<div class="grid gap-4 pt-3 sm:grid-cols-2 lg:grid-cols-4">
					{@render choice(
						m.common_countdown(),
						String(countdown),
						[
							{ value: '0', label: m.video_editor_record_countdown_off() },
							...[3, 5, 10].map((seconds) => ({
								value: String(seconds),
								label: m.video_editor_record_seconds({ seconds })
							}))
						],
						(value) => {
							countdown = value === '10' ? 10 : value === '5' ? 5 : value === '3' ? 3 : 0;
							recorderPreferences.set('countdownSeconds', countdown);
						}
					)}
					{#if includeScreen || includeCamera}
						{@render choice(
							m.video_editor_export_resolution(),
							videoResolution,
							[
								{ value: '720p', label: '1280 × 720' },
								{ value: '1080p', label: '1920 × 1080' },
								{ value: '2160p', label: '3840 × 2160' }
							],
							(value) => {
								videoResolution = value === '720p' || value === '2160p' ? value : '1080p';
								recorderPreferences.set('videoResolution', videoResolution);
								qualityChanged();
							}
						)}
						{@render choice(
							m.video_editor_media_info_frame_rate(),
							String(videoFrameRate),
							[24, 30, 60].map((rate) => ({ value: String(rate), label: `${rate} fps` })),
							(value) => {
								videoFrameRate = value === '24' ? 24 : value === '60' ? 60 : 30;
								recorderPreferences.set('videoFrameRate', videoFrameRate);
								qualityChanged();
							}
						)}
					{/if}
					{#if includeCamera && !cameraId}
						{@render choice(
							m.video_editor_record_camera_facing(),
							cameraFacingMode,
							[
								{ value: 'default', label: m.record_device_default() },
								{ value: 'user', label: m.video_editor_record_camera_front() },
								{ value: 'environment', label: m.video_editor_record_camera_back() }
							],
							(value) => {
								cameraFacingMode = value === 'user' || value === 'environment' ? value : 'default';
								recorderPreferences.set('cameraFacingMode', cameraFacingMode);
								reopen('camera');
							}
						)}
					{/if}
					{#if cloudRepository}
						{@render choice(
							m.editor_storage_destination(),
							storage,
							[
								{ value: 'cloud', label: m.common_openpost_cloud() },
								{ value: 'local', label: m.common_this_device() }
							],
							(value) => (storageChoice = value === 'local' ? 'local' : 'cloud')
						)}
					{/if}
				</div>
				<div class="flex flex-wrap gap-x-6 gap-y-1 pt-3">
					{#if includeScreen}
						{@render option(m.record_system_audio(), includeSystemAudio, setSystemAudio)}
					{/if}
					{#if includeMic}
						{@render option(
							m.video_editor_voiceover_noise_suppression(),
							noiseSuppression,
							(on) => {
								noiseSuppression = on;
								recorderPreferences.set('noiseSuppression', on);
								reopen('microphone');
							}
						)}
						{@render option(m.video_editor_voiceover_auto_gain(), autoGainControl, (on) => {
							autoGainControl = on;
							recorderPreferences.set('autoGainControl', on);
							reopen('microphone');
						})}
					{/if}
				</div>
				{#if hasSelection}
					<p class="pt-2 text-xs text-muted-foreground">
						{m.record_per_minute({ size: perMinute })}
					</p>
				{/if}
			</Disclosure>
		{/if}
	</main>
</div>

<DestructiveConfirmDialog
	bind:open={discardOpen}
	title={m.record_discard_title()}
	description={m.record_discard_body({ elapsed })}
	confirmLabel={m.settings_backup_discard()}
	cancelLabel={m.record_keep()}
	onConfirm={discard}
/>

<style>
	.count {
		animation: count 220ms cubic-bezier(0.16, 1, 0.3, 1);
	}
	@keyframes count {
		from {
			opacity: 0;
			transform: scale(0.92);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.count {
			animation: none;
		}
	}
</style>
