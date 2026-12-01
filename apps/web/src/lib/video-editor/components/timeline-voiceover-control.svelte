<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { mergeProps } from 'bits-ui';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { voiceoverRecorder } from '#lib/video-editor/recorder/voiceover-recorder.svelte.ts';
	import { showToast } from '#lib/toast.ts';

	let {
		projectId,
		oninserted = () => {}
	}: { projectId: string; oninserted?: (itemId: string) => void } = $props();

	let settingsOpen = $state(false);
	const deviceOptions = $derived([
		{ value: '', label: m.video_editor_voiceover_default_mic() },
		...voiceoverRecorder.devices.map((device, index) => ({
			value: device.deviceId,
			label: device.label || m.video_editor_voiceover_mic_number({ number: index + 1 })
		}))
	]);
	const elapsed = $derived.by(() => {
		const seconds = Math.floor(voiceoverRecorder.elapsedMs / 1_000);
		return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	});
	const meterWidth = $derived(
		Math.min(100, Math.round(Math.pow(voiceoverRecorder.level, 0.6) * 130))
	);

	function errorMessage(code: NonNullable<typeof voiceoverRecorder.error>): string {
		return {
			unsupported: m.video_editor_voiceover_error_unsupported(),
			'permission-denied': m.video_editor_voiceover_error_permission(),
			'no-device': m.video_editor_voiceover_error_no_device(),
			'device-busy': m.video_editor_voiceover_error_busy(),
			'start-failed': m.video_editor_voiceover_error_start(),
			'empty-recording': m.video_editor_voiceover_error_empty(),
			'save-failed': m.video_editor_voiceover_error_save()
		}[code];
	}

	$effect(() => {
		const error = voiceoverRecorder.error;
		if (!error) return;
		showToast(errorMessage(error), 'error');
		voiceoverRecorder.clearError();
	});

	$effect(() => {
		if (settingsOpen) {
			void voiceoverRecorder.refreshDevices();
			void voiceoverRecorder.startMonitor();
		} else {
			voiceoverRecorder.stopMonitor();
		}
	});

	onMount(() => {
		const handleDeviceChange = () => void voiceoverRecorder.refreshDevices();
		navigator.mediaDevices?.addEventListener('devicechange', handleDeviceChange);
		void voiceoverRecorder.refreshDevices();
		const unsubscribeInserted = voiceoverRecorder.onInserted(oninserted);
		return () => {
			navigator.mediaDevices?.removeEventListener('devicechange', handleDeviceChange);
			unsubscribeInserted();
		};
	});

	onDestroy(() => {
		voiceoverRecorder.stopMonitor();
		if (voiceoverRecorder.sessionOpen) voiceoverRecorder.cancel();
	});

	function start(): void {
		settingsOpen = false;
		void voiceoverRecorder.start(projectId, m.video_editor_voiceover_track());
	}
</script>

{#if voiceoverRecorder.supported}
	{#if voiceoverRecorder.status === 'idle' || voiceoverRecorder.status === 'requesting'}
		<div
			class="shrink-0 items-center gap-0.5 {voiceoverRecorder.status === 'idle'
				? 'hidden @min-[520px]/program:flex'
				: 'flex'}"
			data-voiceover-control
		>
			<Tip label={m.video_editor_voiceover_record()} hint={m.video_editor_voiceover_record_hint()}>
				{#snippet trigger(props)}
					<Button
						{...props}
						size="icon-xs"
						variant="ghost"
						disabled={voiceoverRecorder.status === 'requesting'}
						aria-label={m.video_editor_voiceover_record()}
						onclick={start}
					>
						{#if voiceoverRecorder.status === 'requesting'}
							<ProtectedIcon
								icon="loading"
								class="size-3.5 animate-spin motion-reduce:animate-none"
							/>
						{:else}
							<ProtectedIcon icon="editor-voiceover" class="size-3.5" />
						{/if}
					</Button>
				{/snippet}
			</Tip>
			<Popover.Root bind:open={settingsOpen}>
				<Popover.Trigger>
					{#snippet child({ props: popoverProps })}
						<Tip label={m.video_editor_voiceover_settings()}>
							{#snippet trigger(tipProps)}
								<Button
									{...mergeProps(popoverProps, tipProps)}
									size="icon-xs"
									variant="ghost"
									disabled={voiceoverRecorder.status === 'requesting'}
									aria-label={m.video_editor_voiceover_settings()}
								>
									<ThemeIcon role="chevron-down" class="size-3" />
								</Button>
							{/snippet}
						</Tip>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content side="top" align="start" class="video-editor-theme w-72 space-y-3 p-3">
					<p class="text-xs font-semibold">{m.video_editor_voiceover_settings()}</p>
					<label class="block space-y-1 text-xs">
						<span>{m.video_editor_voiceover_microphone()}</span>
						<AppSelect
							value={voiceoverRecorder.selectedDeviceId ?? ''}
							options={deviceOptions}
							ariaLabel={m.video_editor_voiceover_microphone()}
							onValueChange={(value) => voiceoverRecorder.setSelectedDeviceId(value || null)}
						/>
					</label>
					<div
						class="h-1.5 overflow-hidden rounded-full bg-[var(--video-editor-control)]"
						role="meter"
						aria-label={m.video_editor_voiceover_input_level()}
						aria-valuemin="0"
						aria-valuemax="100"
						aria-valuenow={meterWidth}
					>
						<div
							class="h-full rounded-full transition-[width] duration-75 {meterWidth > 85
								? 'bg-[var(--video-editor-danger)]'
								: 'bg-[var(--video-editor-accent-strong)]'}"
							style:width={`${meterWidth}%`}
						></div>
					</div>
					<div class="space-y-2 text-xs">
						<label
							class="flex min-h-8 items-center justify-between gap-3 [@media(pointer:coarse)]:min-h-11"
						>
							<span>{m.video_editor_voiceover_noise_suppression()}</span>
							<Checkbox
								checked={voiceoverRecorder.noiseSuppression}
								aria-label={m.video_editor_voiceover_noise_suppression()}
								onCheckedChange={(checked) =>
									voiceoverRecorder.setNoiseSuppression(checked === true)}
							/>
						</label>
						<label
							class="flex min-h-8 items-center justify-between gap-3 [@media(pointer:coarse)]:min-h-11"
						>
							<span>{m.video_editor_voiceover_auto_gain()}</span>
							<Checkbox
								checked={voiceoverRecorder.autoGainControl}
								aria-label={m.video_editor_voiceover_auto_gain()}
								onCheckedChange={(checked) =>
									voiceoverRecorder.setAutoGainControl(checked === true)}
							/>
						</label>
						<label
							class="flex min-h-8 items-center justify-between gap-3 [@media(pointer:coarse)]:min-h-11"
						>
							<span>{m.video_editor_voiceover_mute_timeline()}</span>
							<Checkbox
								checked={voiceoverRecorder.muteTimeline}
								aria-label={m.video_editor_voiceover_mute_timeline()}
								onCheckedChange={(checked) => voiceoverRecorder.setMuteTimeline(checked === true)}
							/>
						</label>
					</div>
					<div
						class="flex min-h-8 items-center justify-between gap-3 text-xs [@media(pointer:coarse)]:min-h-11"
					>
						<span>{m.video_editor_voiceover_sync_offset()}</span>
						<div class="flex items-center gap-1">
							<Button
								size="icon-xs"
								variant="ghost"
								aria-label={m.video_editor_voiceover_sync_earlier()}
								onclick={() =>
									voiceoverRecorder.setSyncOffsetMs(voiceoverRecorder.syncOffsetMs - 10)}
							>
								<ThemeIcon role="remove" />
							</Button>
							<span class="w-14 text-center font-mono tabular-nums">
								{voiceoverRecorder.syncOffsetMs > 0 ? '+' : ''}{voiceoverRecorder.syncOffsetMs} ms
							</span>
							<Button
								size="icon-xs"
								variant="ghost"
								aria-label={m.video_editor_voiceover_sync_later()}
								onclick={() =>
									voiceoverRecorder.setSyncOffsetMs(voiceoverRecorder.syncOffsetMs + 10)}
							>
								<ThemeIcon role="add" />
							</Button>
						</div>
					</div>
				</Popover.Content>
			</Popover.Root>
		</div>
	{:else}
		<div
			class="flex shrink-0 items-center gap-1 rounded-md bg-[color-mix(in_oklch,var(--video-editor-danger)_10%,transparent)] px-1"
			role="group"
			aria-label={m.video_editor_voiceover_active()}
			data-voiceover-control
		>
			<span
				class="size-2 rounded-full bg-[var(--video-editor-danger)] {voiceoverRecorder.status ===
				'recording'
					? 'animate-pulse motion-reduce:animate-none'
					: ''}"
				aria-hidden="true"
			></span>
			<span class="min-w-12 text-center font-mono text-xs tabular-nums">{elapsed}</span>
			{#if voiceoverRecorder.status === 'finalizing'}
				<span
					class="flex min-h-8 items-center gap-1 px-1 text-xs text-muted-foreground md:min-h-7 [@media(pointer:coarse)]:min-h-11"
				>
					<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
					{m.video_editor_voiceover_saving()}
				</span>
			{:else}
				<div
					class="hidden h-1.5 w-10 overflow-hidden rounded-full bg-[var(--video-editor-control)] sm:block"
				>
					<div
						class="h-full rounded-full {meterWidth > 85
							? 'bg-[var(--video-editor-danger)]'
							: 'bg-[var(--video-editor-accent-strong)]'}"
						style:width={`${meterWidth}%`}
					></div>
				</div>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label={voiceoverRecorder.status === 'paused'
						? m.video_editor_voiceover_resume()
						: m.video_editor_voiceover_pause()}
					onclick={() =>
						voiceoverRecorder.status === 'paused'
							? voiceoverRecorder.resume()
							: voiceoverRecorder.pause()}
				>
					{#if voiceoverRecorder.status === 'paused'}
						<ProtectedIcon icon="play" />
					{:else}
						<ProtectedIcon icon="pause" />
					{/if}
				</Button>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label={m.video_editor_voiceover_stop()}
					onclick={() => void voiceoverRecorder.stop(projectId, m.video_editor_voiceover_track())}
				>
					<ProtectedIcon icon="editor-stop" class="text-[var(--video-editor-danger)]" />
				</Button>
				<Button
					size="icon-xs"
					variant="ghost"
					aria-label={m.video_editor_voiceover_cancel()}
					onclick={() => voiceoverRecorder.cancel()}
				>
					<ThemeIcon role="close" />
				</Button>
			{/if}
		</div>
	{/if}
{/if}
