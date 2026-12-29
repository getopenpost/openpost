<!--
	A microphone for a text field. Put it in the field's row of tools: while someone speaks it
	takes the row over. The recorder and the speech engine load on the first press.
-->
<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { hasKeptRecordings } from './device-data.ts';
	import { canRecordVoice, registerMicrophone } from './surfaces.ts';
	import type VoiceBar from './voice-bar.svelte';
	import type { VoiceSession, VoiceSurface } from './session.svelte.ts';

	let {
		name,
		insert,
		saved,
		held = false,
		start = false,
		disabled = false,
		class: className = ''
	}: {
		/** Names the field, so a recording finds it again after a reload. */
		name: string;
		/** Puts the words at the caret, as one undo step, and selects them. False when it cannot. */
		insert: (text: string) => boolean;
		/** Whether everything in the field is stored outside this page. */
		saved: boolean;
		/** The field's words are only in memory after it closes. */
		held?: boolean;
		/** Start listening as soon as the field is there. */
		start?: boolean;
		disabled?: boolean;
		class?: string;
	} = $props();

	const supported = canRecordVoice();
	const surface: VoiceSurface = {
		name: untrack(() => name),
		insert: (text) => insert(text)
	};
	let loaded = $state.raw<{ voice: VoiceSession; Bar: typeof VoiceBar }>();
	let loading: Promise<void> | undefined;
	let gone = false;
	let button = $state<HTMLButtonElement>();
	let returnTo: Element | null = null;
	const shown = $derived(
		loaded && loaded.voice.phase !== 'idle' && loaded.voice.belongsTo(surface) ? loaded : undefined
	);

	function load() {
		loading ??= Promise.all([import('./voice.ts'), import('./voice-bar.svelte')]).then(
			([{ voice }, { default: Bar }]) => {
				if (gone) return;
				loaded = { voice, Bar };
				voice.attach(surface);
			},
			(cause) => {
				loading = undefined;
				throw cause;
			}
		);
		return loading;
	}
	async function press() {
		if (disabled) return;
		if (loaded?.voice.phase === 'listening') return void loaded.voice.stop();
		returnTo = document.activeElement;
		try {
			await load();
			if (gone || disabled) return;
			await loaded?.voice.start(surface);
		} catch (cause) {
			showToast(toUserMessage(cause, m.video_editor_voiceover_error_start()), 'error');
		}
	}
	async function discard() {
		loaded?.voice.discard();
		await tick();
		if (returnTo instanceof HTMLElement && returnTo !== document.body && returnTo.isConnected)
			returnTo.focus();
		else button?.focus();
	}
	onMount(() => {
		if (!supported) return;
		const unregister = registerMicrophone(() => void press());
		if (start) void press();
		else if (hasKeptRecordings()) void load().catch(() => undefined);
		return () => {
			gone = true;
			unregister();
			loaded?.voice.detach(surface, !held);
		};
	});
	$effect(() => {
		loaded?.voice.syncOwner();
	});
	$effect(() => {
		if (saved) loaded?.voice.saved(surface);
	});
</script>

{#if shown}
	<shown.Bar voice={shown.voice} ondiscard={discard} onagain={press} />
{:else if supported}
	<button
		bind:this={button}
		type="button"
		class={[
			'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-[color,background-color,transform] hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.96] disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none [@media(pointer:coarse)]:size-11',
			className
		]}
		{disabled}
		aria-label={m.voice_note_say()}
		aria-keyshortcuts="Control+Alt+V Meta+Alt+V"
		data-testid="voice-note"
		onpointerdown={() => void load().catch(() => undefined)}
		onclick={() => void press()}
	>
		<ProtectedIcon icon="editor-voiceover" class="size-4.5" />
	</button>
{/if}
