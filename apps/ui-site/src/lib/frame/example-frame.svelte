<script lang="ts">
	import { setMode } from 'mode-watcher';
	import { toast } from 'svelte-sonner';
	import type { ClassValue } from 'svelte/elements';
	import { afterNavigate } from '$app/navigation';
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

	function tell(message: ToFrame) {
		frame?.contentWindow?.postMessage(message, location.origin);
	}

	function receive(event: MessageEvent) {
		const message = readMessage<FromFrame>(event, frame?.contentWindow);
		if (message?.type === 'openpost-ui:ready') {
			ready = true;
			tell({ type: 'openpost-ui:open', path });
		}
		if (message?.type === 'openpost-ui:scheme') setMode(message.scheme);
		if (message?.type === 'openpost-ui:elsewhere')
			toast('That page is not one of the examples.', { id: 'elsewhere' });
	}

	$effect(() => {
		if (ready) tell({ type: 'openpost-ui:wear', theme: worn.theme, scheme: worn.scheme });
	});
	// One app stays open from example to example. A second click on the same one returns to its page.
	afterNavigate(() => {
		if (ready) tell({ type: 'openpost-ui:open', path });
	});
</script>

<svelte:window onmessage={receive} />

<iframe
	bind:this={frame}
	src="/frame"
	{title}
	class={['block size-full border-0 bg-background', className]}
></iframe>
