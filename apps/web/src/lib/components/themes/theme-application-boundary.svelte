<script lang="ts">
	import { onDestroy } from 'svelte';
	import { WebThemeRuntime } from '#lib/themes/runtime.ts';
	import type { ThemeScheme, WebResolvedTheme } from '#lib/themes/contracts.ts';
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
