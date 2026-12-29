<script lang="ts">
	import { onMount, type Component, type Snippet } from 'svelte';
	import { mode, setMode } from 'mode-watcher';
	import { beforeNavigate, goto } from '$app/navigation';
	import { Button } from '@openpost/ui/components/button';
	import { themeTryOn } from '@openpost/web/lib/themes/try-on.svelte.ts';
	import { overwriteGetLocale } from '@openpost/web/lib/paraglide/runtime.js';
	import '@openpost/web/routes/layout.css';
	import { readMessage, type FromFrame, type ToFrame } from '#lib/frame/messages.ts';
	import { isExample } from '#lib/frame/pages.ts';
	import { workspaceID } from '#lib/samples/world.ts';

	let { children }: { children: Snippet } = $props();
	let AppLayout = $state.raw<Component<{ children: Snippet }> | null>(null);
	let failed = $state(false);
	let dressed = $state(false);

	document.documentElement.dataset.exampleFrame = '';
	overwriteGetLocale(() => 'en');

	function tell(message: FromFrame) {
		window.parent.postMessage(message, location.origin);
	}

	function receive(event: MessageEvent) {
		const message = readMessage<ToFrame>(event, window.parent);
		if (message?.type === 'openpost-ui:open') void goto(message.path, { replace: true });
		if (message?.type !== 'openpost-ui:wear') return;
		themeTryOn.show(workspaceID, message.theme);
		if (mode.current !== message.scheme) setMode(message.scheme);
		dressed = true;
	}

	function loadLayout() {
		failed = false;
		const [load] = Object.values(
			import.meta.glob<{ default: Component<{ children: Snippet }> }>(
				'../../../../web/src/routes/+layout.svelte'
			)
		);
		void load()
			.then((module) => {
				AppLayout = module.default;
			})
			.catch(() => {
				failed = true;
			});
	}

	onMount(() => {
		tell({ type: 'openpost-ui:ready' });
		loadLayout();
	});

	// The app links to more pages than there are samples for. Those stay closed.
	beforeNavigate(({ to, willUnload, cancel }) => {
		if (willUnload || !to || isExample(to.url.pathname)) return;
		cancel();
		tell({ type: 'openpost-ui:elsewhere' });
	});

	$effect(() => {
		if (dressed && mode.current) tell({ type: 'openpost-ui:scheme', scheme: mode.current });
	});
</script>

<svelte:window onmessage={receive} />

{#if AppLayout && dressed}
	<AppLayout {children} />
{:else}
	<div class="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-center text-sm">
		{#if failed}
			<p role="alert">Couldn’t load the example.</p>
			<Button variant="outline" onclick={loadLayout}>Try again</Button>
		{:else}
			<p role="status" class="text-muted-foreground">Loading example…</p>
		{/if}
	</div>
{/if}
