<script lang="ts">
	import { onMount, type Component, type Snippet } from 'svelte';
	import { mode, setMode } from 'mode-watcher';
	import { page } from '$app/state';
	import { themeTryOn } from '@openpost/web/lib/themes/try-on.svelte.ts';
	import { overwriteGetLocale } from '@openpost/web/lib/paraglide/runtime.js';
	import '@openpost/web/routes/layout.css';
	import { readMessage, type FromFrame, type ToFrame } from '#lib/frame/messages.ts';
	import { sampleWorkspaceID } from '#lib/samples/workspace.ts';

	let { children }: { children: Snippet } = $props();
	let AppLayout = $state.raw<Component<{ children: Snippet }> | null>(null);
	let dressed = $state(false);

	document.documentElement.dataset.exampleFrame = '';
	overwriteGetLocale(() => 'en');

	function tell(message: FromFrame) {
		window.parent.postMessage(message, location.origin);
	}

	function receive(event: MessageEvent) {
		const message = readMessage<ToFrame>(event, window.parent);
		if (message?.type !== 'openpost-ui:wear') return;
		themeTryOn.show(sampleWorkspaceID, message.theme);
		if (mode.current !== message.scheme) setMode(message.scheme);
		dressed = true;
	}

	onMount(() => {
		// Opened on its own, without the site around it, the app shows its default theme.
		if (window.parent === window) dressed = true;
		else tell({ type: 'openpost-ui:ready' });
		// The app's route types name the app's routes. A glob keeps them out of this project.
		const [load] = Object.values(import.meta.glob('../../../../web/src/routes/+layout.svelte'));
		void load().then((module) => {
			AppLayout = (module as { default: Component<{ children: Snippet }> }).default;
		});
	});

	$effect(() => {
		if (dressed && mode.current) tell({ type: 'openpost-ui:scheme', scheme: mode.current });
	});
	$effect(() => {
		if (AppLayout) tell({ type: 'openpost-ui:path', path: page.url.pathname });
	});
</script>

<svelte:window onmessage={receive} />

{#if AppLayout && dressed}<AppLayout {children} />{/if}
