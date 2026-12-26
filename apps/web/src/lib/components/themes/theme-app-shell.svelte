<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { mode } from 'mode-watcher';
	import { captureClientException, isUnsupportedBrowserError } from '@openpost/telemetry';

	import { resolvedThemeQueryOptions } from '@openpost/query-catalog';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { createThemeQueryAPI } from '#lib/query/themes.ts';
	import { themeTryOn } from '#lib/themes/try-on.svelte.ts';
	import { toWebResolvedTheme } from '#lib/themes/web-resolved.ts';
	import type { ThemeManifest, ThemeScheme, WebResolvedTheme } from '@openpost/ui/themes/index';

	let { publicDefault = false }: { publicDefault?: boolean } = $props();
	let publicManifest = $state.raw<ThemeManifest | null>(null);
	$effect(() => {
		if (!publicDefault || publicManifest) return;
		void import('@openpost/ui/themes/builtins/default')
			.then(({ defaultTheme }) => {
				publicManifest = defaultTheme;
			})
			.catch((error) =>
				captureClientException(error, {
					error_boundary: isUnsupportedBrowserError(error)
						? 'theme_unsupported_browser'
						: 'public_theme_startup'
				})
			);
	});

	const themeApi = createThemeQueryAPI();

	let authState = $derived($auth);
	let workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	// The API resolves light or dark only, so the user's system preference is
	// turned into an effective scheme here before it reaches the resolver.
	let systemDark = $state(false);
	$effect(() => {
		if (typeof window === 'undefined') return;
		const query = window.matchMedia('(prefers-color-scheme: dark)');
		systemDark = query.matches;
		const onChange = (event: MediaQueryListEvent) => (systemDark = event.matches);
		query.addEventListener('change', onChange);
		return () => query.removeEventListener('change', onChange);
	});

	let preferredMode = $derived(mode.current ?? 'system');
	let effectiveScheme: ThemeScheme = $derived(
		preferredMode === 'dark' || (preferredMode === 'system' && systemDark) ? 'dark' : 'light'
	);

	const resolved = createQuery(() =>
		resolvedThemeQueryOptions(themeApi, workspaceID, effectiveScheme)
	);

	let active = $derived(
		typeof document !== 'undefined' &&
			(publicDefault || (authState.isAuthenticated && Boolean(workspaceID)))
	);
	let ThemeApplicationBoundary = $state<
		typeof import('./theme-application-boundary.svelte').default | null
	>(null);
	$effect(() => {
		if (!active || ThemeApplicationBoundary) return;
		let current = true;
		void import('./theme-application-boundary.svelte')
			.then((module) => {
				if (current) ThemeApplicationBoundary = module.default;
			})
			.catch((error) => {
				// The complete CSS fallback keeps the app usable if the theme download fails.
				// Engines without regex lookbehind (Safari below 16.4) cannot evaluate
				// the theme runtime at all. That is an expected unsupported-browser
				// path, not a stale chunk, and must never trigger reload recovery.
				captureClientException(error, {
					error_boundary: isUnsupportedBrowserError(error)
						? 'theme_unsupported_browser'
						: 'theme_startup'
				});
			});
		return () => {
			current = false;
		};
	});
	// Hold the last resolved theme across workspace or scheme changes so a
	// switch never flashes the Workshop fallback while the new query loads.
	// The boundary keeps the retained theme applied until fresh data arrives.
	let retainedTheme = $state<WebResolvedTheme | null>(null);
	$effect(() => {
		if (resolved.data) retainedTheme = toWebResolvedTheme(resolved.data);
	});
	let theme = $derived.by<WebResolvedTheme | null>(() => {
		if (authState.isAuthenticated && workspaceID && retainedTheme) return retainedTheme;
		if (!publicDefault || !publicManifest) return null;
		return resolveManifest(publicManifest);
	});

	// Browsing themes shows each one on the page itself before anything is saved.
	const tried = $derived.by<WebResolvedTheme | null>(() => {
		const current = themeTryOn.current;
		if (!authState.isAuthenticated || !current || current.workspaceID !== workspaceID) return null;
		return current.manifest.schemes[effectiveScheme] ? resolveManifest(current.manifest) : null;
	});
	// A chosen theme stays on until the saved one has been read back.
	$effect(() => {
		const current = themeTryOn.current;
		if (
			current?.kept &&
			retainedTheme?.id === current.manifest.id &&
			retainedTheme.revision === current.manifest.revision
		)
			themeTryOn.clear();
	});

	function resolveManifest(manifest: ThemeManifest): WebResolvedTheme {
		return {
			id: manifest.id,
			revision: manifest.revision,
			name: manifest.name,
			iconPack: manifest.iconPack,
			source: manifest.revision.startsWith('builtin-') ? 'builtin' : 'organization',
			requestedScheme: effectiveScheme,
			scheme: effectiveScheme,
			manifest: structuredClone(manifest.schemes[effectiveScheme]!),
			fonts: structuredClone(manifest.fonts),
			assets: structuredClone(manifest.assets)
		};
	}
</script>

{#if active && ThemeApplicationBoundary}
	<ThemeApplicationBoundary
		{active}
		scheme={effectiveScheme}
		theme={tried ?? theme}
		trying={Boolean(tried)}
		workspaceId={authState.isAuthenticated && resolved.data ? workspaceID : ''}
		pending={authState.isAuthenticated && resolved.isPending}
	/>
{/if}
