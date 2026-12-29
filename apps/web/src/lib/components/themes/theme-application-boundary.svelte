<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { WebThemeRuntime } from '@openpost/ui/themes/runtime';
	import type { ThemeScheme, WebResolvedTheme } from '@openpost/ui/themes/contracts';
	import { resolveDefaultTheme } from '@openpost/ui/themes/default-theme';
	import { createWebThemeRuntime } from '#lib/themes/bundled-fonts.ts';
	import {
		forgetStartTheme,
		releaseStartTheme,
		rememberStartTheme,
		startThemeShown
	} from '#lib/themes/start-theme.ts';

	let {
		active,
		scheme,
		theme,
		workspaceId = '',
		pending = false,
		trying = false,
		runtime = createWebThemeRuntime()
	}: {
		active: boolean;
		scheme: ThemeScheme;
		theme: WebResolvedTheme | null;
		/** The workspace the theme belongs to, or empty on public pages. */
		workspaceId?: string;
		/** The workspace's theme is still on its way. */
		pending?: boolean;
		/** The theme is only being tried on. The next load must not start in it. */
		trying?: boolean;
		runtime?: WebThemeRuntime;
	} = $props();

	$effect(() => {
		if (!('document' in globalThis)) return;
		const root = globalThis.document.documentElement;
		if (!active) {
			runtime.clear(root);
			releaseStartTheme();
			forgetStartTheme();
			return;
		}
		// The first frame already wears this workspace's theme. Wait for the real one.
		if (!theme && pending && startThemeShown()) return;
		const workspace = theme && !trying && workspaceId;
		void runtime.apply(theme ?? unavailableTheme(scheme), root).then((applied) => {
			if (!applied) return;
			releaseStartTheme();
			if (workspace) rememberStartTheme(root, workspace, theme.scheme);
		});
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
