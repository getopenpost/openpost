<script lang="ts">
	import { onDestroy } from 'svelte';
	import { WebThemeRuntime } from '@openpost/ui/themes/runtime';
	import type { ThemeScheme, WebResolvedTheme } from '@openpost/ui/themes/contracts';
	import { resolveDefaultTheme } from '@openpost/ui/themes/default-theme';

	let {
		active,
		scheme,
		theme,
		runtime = new WebThemeRuntime()
	}: {
		active: boolean;
		scheme: ThemeScheme;
		theme: WebResolvedTheme | null;
		runtime?: WebThemeRuntime;
	} = $props();

	$effect(() => {
		if (!('document' in globalThis)) return;
		const root = globalThis.document.documentElement;
		if (!active) {
			runtime.clear(root);
			return;
		}
		void runtime.apply(theme ?? unavailableTheme(scheme), root);
	});

	onDestroy(() => {
		if ('document' in globalThis) runtime.clear(globalThis.document.documentElement);
	});

	function unavailableTheme(requestedScheme: ThemeScheme): WebResolvedTheme {
		return {
			...resolveDefaultTheme(requestedScheme),
			source: 'fallback',
			fallbackReason: 'missing-theme'
		};
	}
</script>
