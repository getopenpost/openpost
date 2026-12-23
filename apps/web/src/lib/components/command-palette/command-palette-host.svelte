<script lang="ts" module>
	export { commandPalette } from './palette-store.svelte';
</script>

<script lang="ts">
	import { captureClientException } from '@openpost/telemetry';
	import { isApplePlatform } from '#lib/shortcuts.ts';
	import { commandPalette } from './palette-store.svelte';

	interface Props {
		/** The signed-in shell is mounted, so Preferences and Feedback can open. */
		shellDialogs: boolean;
		isInstanceAdmin: boolean;
	}

	let { shellDialogs, isInstanceAdmin }: Props = $props();

	let Palette = $state<typeof import('./command-palette.svelte').default | null>(null);
	let loadRequested = false;
	const showHostedBilling =
		typeof document !== 'undefined' &&
		document.querySelector('meta[name="openpost-edition"]')?.getAttribute('content') === 'cloud';

	// Downloaded once the page has settled, so the first ⌘K opens at once and keeps the first keys.
	let settled = $state(false);
	$effect(() => {
		const timer = setTimeout(() => (settled = true), 2_500);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		if ((!commandPalette.isOpen && !settled) || loadRequested) return;
		loadRequested = true;
		void import('./command-palette.svelte')
			.then((module) => (Palette = module.default))
			.catch((error) => {
				loadRequested = false;
				commandPalette.close();
				captureClientException(error, { error_boundary: 'command_palette' });
			});
	});

	// ⌘K / Ctrl+K is a modifier chord, so it also works from inside text fields.
	// No editor binds it; a surface that ever does can call preventDefault first.
	function onKeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.repeat || event.isComposing) return;
		if (event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey) return;
		const apple = isApplePlatform();
		if (apple ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return;
		event.preventDefault();
		commandPalette.toggle();
	}
</script>

<svelte:window onkeydown={onKeydown} />

{#if Palette}
	<Palette {shellDialogs} {isInstanceAdmin} {showHostedBilling} />
{/if}
