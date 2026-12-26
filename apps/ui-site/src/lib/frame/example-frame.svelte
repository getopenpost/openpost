<script lang="ts">
	import { setMode } from 'mode-watcher';
	import type { ClassValue } from 'svelte/elements';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import { readMessage, type FromFrame, type ToFrame } from './messages.ts';

	interface Props {
		/** The page of the app to open, as the app writes its own addresses. */
		path: string;
		title: string;
		class?: ClassValue;
	}

	let { path, title, class: className }: Props = $props();
	let frame = $state<HTMLIFrameElement>();
	let ready = $state(false);

	function receive(event: MessageEvent) {
		const message = readMessage<FromFrame>(event, frame?.contentWindow);
		if (message?.type === 'openpost-ui:ready') ready = true;
		if (message?.type === 'openpost-ui:scheme') setMode(message.scheme);
	}

	$effect(() => {
		if (!ready) return;
		const message: ToFrame = {
			type: 'openpost-ui:wear',
			theme: worn.theme,
			scheme: worn.scheme
		};
		frame?.contentWindow?.postMessage(message, location.origin);
	});
</script>

<svelte:window onmessage={receive} />

{#key path}
	<iframe
		bind:this={frame}
		src="/frame#{path}"
		{title}
		class={['block size-full border-0 bg-background', className]}
	></iframe>
{/key}
