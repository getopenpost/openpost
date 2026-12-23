<!--
	The recording in a field's row of tools. While someone speaks, or their words are being
	written, it takes the row. When it has a question it gets a line of its own.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { formatBytes } from '#lib/byte-size.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { blockedBy, permissionHelp } from '#lib/video-editor/recorder/permission-help.ts';
	import { mapRecorderError } from '#lib/video-editor/recorder/record-mime.ts';
	import LevelMeter from './level-meter.svelte';
	import type { VoiceSession } from './session.svelte.ts';

	let {
		voice,
		ondiscard,
		onagain
	}: { voice: VoiceSession; ondiscard: () => void; onagain: () => void } = $props();

	let stop = $state<HTMLButtonElement | null>(null);
	$effect(() => stop?.focus({ preventScroll: true }));

	const clock = (seconds: number) =>
		`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
	const size = (bytes: number) =>
		formatBytes(bytes, { base: 'si', locale: getLocaleTag(), maximumFractionDigits: 0 }) ?? '';
	const microphoneProblem = () => {
		const code = mapRecorderError(voice.cause);
		if (code === 'no-device') return m.video_editor_voiceover_error_no_device();
		if (code === 'device-busy') return m.video_editor_voiceover_error_busy();
		return m.video_editor_voiceover_error_start();
	};
	const message = $derived.by(() => {
		switch (voice.phase) {
			case 'asking':
				return m.voice_note_private();
			case 'consent':
				return m.voice_note_needs_download({ size: size(voice.bytes) });
			case 'downloading':
				return m.voice_note_downloading({
					received: size(voice.download.received),
					total: size(voice.download.total)
				});
			case 'writing':
				return m.voice_note_writing();
			case 'found':
				return voice.recording?.text === undefined
					? m.voice_note_found({
							duration: clock(Math.round(voice.recording?.seconds ?? 0)),
							time: new Intl.DateTimeFormat(getLocaleTag(), { timeStyle: 'short' }).format(
								voice.recording?.startedAt
							)
						})
					: m.voice_note_ready();
			case 'blocked':
				return permissionHelp(blockedBy(voice.cause));
			case 'failed':
				if (voice.failure === 'microphone') return microphoneProblem();
				if (voice.failure === 'silent') return m.voice_note_silent();
				return voice.failure === 'download'
					? m.voice_note_download_failed()
					: toUserMessage(voice.cause, m.voice_note_failed());
			default:
				return '';
		}
	});
	const action = $derived.by(() => {
		switch (voice.phase) {
			case 'consent':
				return { label: m.common_download(), run: () => void voice.write(true) };
			case 'found':
				return {
					label: voice.recording?.text === undefined ? m.voice_note_write() : m.voice_note_insert(),
					run: () => void voice.write()
				};
			case 'blocked':
				return { label: m.common_retry(), run: onagain };
			case 'failed':
				if (voice.failure === 'silent')
					return { label: m.common_retry(), run: () => (voice.discard(), onagain()) };
				return {
					label: m.common_retry(),
					run: voice.failure === 'microphone' ? onagain : () => void voice.write(true)
				};
			default:
				return undefined;
		}
	});

	/** Space ends it and Escape throws it away, wherever the focus is. */
	function key(event: KeyboardEvent) {
		if (!voice.live || event.isComposing || event.repeat) return;
		if (event.key === 'Escape') ondiscard();
		else {
			if (event.key !== ' ' || voice.phase !== 'listening') return;
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				(target.isContentEditable || target.matches('input, textarea, button, [role=button]'))
			)
				return;
			void voice.stop();
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	}
</script>

<svelte:window onkeydowncapture={key} />

<div
	class={[
		'voice-bar flex min-h-11 w-full min-w-0 items-center gap-2 md:min-h-8 [@media(pointer:coarse)]:min-h-11',
		voice.live ? 'live' : 'flex-wrap'
	]}
	role="group"
	aria-label={m.voice_note_say()}
	data-testid="voice-bar"
	data-phase={voice.phase}
>
	<Button
		type="button"
		variant="ghost"
		size="icon-sm"
		class="-ms-2 shrink-0 text-muted-foreground"
		aria-label={m.settings_backup_discard()}
		onclick={ondiscard}><ThemeIcon role="close" class="size-4" /></Button
	>
	{#if voice.phase === 'listening'}
		<LevelMeter level={() => voice.level} label={m.video_editor_voiceover_input_level()} />
		<span class="shrink-0 text-sm text-muted-foreground tabular-nums">{clock(voice.seconds)}</span>
		<Button
			bind:ref={stop}
			type="button"
			size="sm"
			variant="outline"
			class="shrink-0"
			aria-keyshortcuts="Space"
			onclick={() => void voice.stop()}
		>
			<span class="size-2.5 rounded-xs bg-(--action-focal)" aria-hidden="true"
			></span>{m.video_editor_stop()}
		</Button>
	{:else}
		<div class="min-w-0 grow basis-40 py-1">
			<p
				class="text-sm text-pretty text-muted-foreground"
				aria-hidden={voice.phase === 'downloading'}
			>
				{message}
			</p>
			{#if voice.phase === 'downloading'}
				{@const { received, total } = voice.download}
				<div
					class="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
					role="progressbar"
					aria-label={message}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.floor((received / total) * 100)}
				>
					<div
						class="received h-full w-full origin-left bg-(--action-focal) rtl:origin-right"
						style:transform="scaleX({received / total})"
					></div>
				</div>
			{/if}
		</div>
		{#if action}
			<Button
				type="button"
				size="sm"
				variant="outline"
				class="ms-auto shrink-0"
				onclick={action.run}>{action.label}</Button
			>
		{/if}
	{/if}
</div>
<p class="sr-only" role="status">
	{voice.phase === 'listening'
		? m.voice_note_listening()
		: voice.phase === 'downloading'
			? ''
			: message}
</p>

<style>
	/* The row belongs to the voice while it is live. A question goes on its own line. */
	:global(:has(> .voice-bar)) {
		flex-wrap: wrap;
	}
	.voice-bar:not(.live) {
		order: 1;
	}
	:global(:has(> .voice-bar.live) > :not(.voice-bar, .sr-only)) {
		display: none;
	}
	.received {
		transition: transform 200ms linear;
	}
	@media (prefers-reduced-motion: reduce) {
		.received {
			transition: none;
		}
	}
</style>
