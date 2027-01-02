import { releaseHighlights } from '../../scripts/release-highlights.ts';
import adapter from '@sveltejs/adapter-static';
import { pdfPreviewAssets } from '../../packages/social-preview/pdf-assets.ts';
import { cssTarget } from '../../packages/ui/css-target.ts';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { appManifest } from './src/lib/pwa/manifest.ts';
import { withPwa } from '@vite-pwa/sveltekit';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	defineConfig,
	searchForWorkspaceRoot,
	type Plugin,
	type PluginOption,
	type UserConfig
} from 'vite';
import { postHogSourceMaps } from '../../scripts/posthog-source-maps.ts';
import { phonemizerRuntimePlugin } from './src/lib/build/phonemizer-runtime.ts';
import { ownLanguagePlugin } from './src/lib/build/own-language.ts';
import { devProxy } from './dev-proxy.ts';

// Options live in project.inlang/paraglide.config.js, shared with `generate:i18n`.
// Dev, checks and browser tests use locale modules: unbundled, one module per
// message makes every isolated test page load thousands of files. Production
// builds switch to message modules so each message tree-shakes.
function paraglidePlugin(command: 'build' | 'serve'): PluginOption {
	const outputStructure = command === 'build' ? 'message-modules' : 'locale-modules';
	// SAFETY: paraglideVitePlugin returns a Vite-compatible plugin, but its package type is not assignable to this Vite version.
	return paraglideVitePlugin({ project: './project.inlang', outputStructure }) as PluginOption;
}
const isVitest = process.env.VITEST === 'true';
const sourceMaps = postHogSourceMaps('app');
const frontendRoot = fileURLToPath(new URL('.', import.meta.url));
const dependencyRoots = [
	fileURLToPath(new URL('node_modules', import.meta.url)),
	fileURLToPath(new URL('../../node_modules', import.meta.url))
]
	.filter(existsSync)
	.map((path) => realpathSync(path));

const keptPages = {
	cacheName: 'openpost-pages-2',
	precacheFallback: { fallbackURL: '/offline.html' },
	expiration: { maxEntries: 32, maxAgeSeconds: 7 * 24 * 60 * 60 },
	cacheableResponse: { statuses: [200], headers: { 'Content-Type': 'text/html' } }
};

// withPwa runs the sveltekit() plugin itself so it can add the service worker build.
const svelteKitPlugins = (
	await Promise.all(
		withPwa(
			{
				dynamicCompileOptions: ({ filename }) =>
					filename.includes('node_modules') ? undefined : { runes: true },
				files: { assets: process.env.OPENPOST_BUILD_PUBLIC_DIR || 'static' },
				adapter: adapter({
					pages: 'build',
					assets: 'build',
					fallback: 'index.html',
					// Text assets are selectively precompressed after the Vite build.
					// Adapter-wide compression would also duplicate the large image-editor model files.
					precompress: false,
					strict: true
				})
			},
			{
				base: '/',
				scope: '/',
				registerType: 'prompt',
				injectRegister: false,
				includeManifestIcons: false,
				// F-007: SW must not cache dev builds. `devOptions.enabled` defaults
				// to false but we set it explicitly so a future plugin default change
				// cannot reintroduce the first-load race where a stale SW serves old
				// hashes while Vite is still compiling generated SvelteKit nodes.
				devOptions: { enabled: false },
				generateSW: {
					// Cache the small offline page and install assets, not every editor and AI bundle.
					globPatterns: ['client/offline.html', 'client/assets/brand/*.{png,svg}'],
					// These are static files, not SvelteKit routes. Preserve their extensions.
					modifyURLPrefix: { 'client/': '' },
					manifestTransforms: [],
					globIgnores: ['prerendered/**'],
					navigateFallback: null,
					clientsClaim: true,
					runtimeCaching: [
						{
							// The start page opens at once from the copy this browser has. app.html starts
							// over with the server's page when that copy turns out to be an older version.
							urlPattern: ({ request, url, sameOrigin }) =>
								sameOrigin && request.mode === 'navigate' && !url.search && url.pathname === '/',
							handler: 'StaleWhileRevalidate',
							options: keptPages
						},
						{
							// Auth callbacks, token-bearing URLs and API documents must never enter Cache Storage.
							urlPattern: ({ request, url, sameOrigin }) =>
								sameOrigin &&
								request.mode === 'navigate' &&
								!url.search &&
								/^\/(?:media\/?$|(?:image-editor|video-editor|quick-cut|record|publications|calendar|settings|analytics|communications|growth|editors)(?:\/|$))/.test(
									url.pathname
								),
							handler: 'NetworkFirst',
							options: { ...keptPages, networkTimeoutSeconds: 3 }
						},
						{
							urlPattern: ({ url, sameOrigin }) =>
								sameOrigin && url.pathname.startsWith('/_app/immutable/'),
							handler: 'CacheFirst',
							options: {
								cacheName: 'openpost-app-assets-1',
								// Files with a content hash are the same for everybody, however they are asked for.
								matchOptions: { ignoreVary: true },
								expiration: {
									// Several builds' worth. A page that needs more files than this evicts
									// ones it is still reading, and the browser reports them as failed.
									maxEntries: 4000,
									maxAgeSeconds: 30 * 24 * 60 * 60
								},
								cacheableResponse: { statuses: [200] }
							}
						},
						{
							urlPattern: ({ url, sameOrigin }) =>
								sameOrigin && /^\/image-editor-models\/[a-f0-9]{64}$/.test(url.pathname),
							handler: 'CacheFirst',
							options: {
								cacheName: 'openpost-image-editor-models-1.7.0',
								expiration: {
									// Matches the 22 shipped content-addressed chunks (isnet_quint8 + CPU/WebGPU runtimes).
									maxEntries: 22,
									maxAgeSeconds: 365 * 24 * 60 * 60
								},
								cacheableResponse: { statuses: [200] }
							}
						}
					]
				},
				manifest: appManifest
			}
		)
	)
).flat();

const appFrameworkPlugins = isVitest
	? svelteKitPlugins.filter((plugin) => plugin.name !== 'vite-plugin-sveltekit-compile')
	: svelteKitPlugins;
// Vite drops null values during config merges. Set this after merging so Vitest
// never starts a project watcher that can reopen while its initial scan settles.
const testProjectWatcherPlugin: Plugin = {
	name: 'openpost-vitest-project-watcher',
	enforce: 'post',
	configResolved(config) {
		config.server.watch = null;
	}
};
const testMediaStubPlugin: Plugin = {
	name: 'openpost-vitest-media-stub',
	configureServer(server) {
		// Browser component tests use deliberate fake media IDs. Settle them here
		// so they cannot fall through the production proxy into SvelteKit SSR.
		server.middlewares.use((request, response, next) => {
			if (!request.url?.startsWith('/media/')) return next();
			response.statusCode = 404;
			response.end();
		});
	}
};

export default defineConfig(({ command, isSsrBuild }) => {
	const config: UserConfig = {
		// Editor extensions must share one state/view instance across transitive dependencies.
		resolve: { dedupe: ['@codemirror/state', '@codemirror/view'] },
		cacheDir:
			isVitest && process.env.NODE_ENV === 'production'
				? 'node_modules/.vite-vitest-production'
				: isVitest && process.env.OPENPOST_VITEST_CACHE_SLOT
					? `node_modules/.vite-vitest-slot-${process.env.OPENPOST_VITEST_CACHE_SLOT}`
					: undefined,
		define: {
			__OPENPOST_RELEASES__: JSON.stringify(
				releaseHighlights(fileURLToPath(new URL('../..', import.meta.url)))
			),
			'import.meta.env.VITE_APP_MODE': JSON.stringify(process.env.VITE_APP_MODE || 'web')
		},
		plugins: [
			pdfPreviewAssets(),
			phonemizerRuntimePlugin(),
			...(isVitest ? [testMediaStubPlugin, testProjectWatcherPlugin] : []),
			tailwindcss(),
			...appFrameworkPlugins,
			paraglidePlugin(command),
			ownLanguagePlugin({
				everyLanguage: [
					'src/lib/workflows/catalog.ts',
					'src/lib/video-editor/timeline/utils/track-names.ts'
				]
			}),
			...sourceMaps.plugins
		],
		build: {
			cssTarget,
			sourcemap: sourceMaps.enabled && !isSsrBuild ? 'hidden' : false
		},
		environments: {
			client: {
				build: {
					rolldownOptions: {
						output: {
							// Every text and icon is a module of its own, and each set of pages that shares one
							// would get another file: hundreds under 3 KB. Small sets join a similar one. Only
							// modules without imports of their own may do that, or pages would load each other.
							codeSplitting: {
								groups: [
									{
										name: 'svelte',
										test: /\/node_modules\/(?:svelte|esm-env|clsx)\//,
										priority: 3
									},
									{
										name: 'language',
										test: /openpost-language$|\/paraglide\/runtime\.js$/,
										priority: 2
									},
									{
										name: 'words',
										test: /\/paraglide\/messages\/(?!_index)/,
										entriesAware: true,
										entriesAwareMergeThreshold: 4 * 1024,
										priority: 1
									},
									{
										name: 'icons',
										test: /\/@lucide\/svelte\/|\/assets\/logos\//,
										entriesAware: true,
										entriesAwareMergeThreshold: 4 * 1024,
										priority: 1
									}
								]
							}
						}
					}
				}
			}
		},
		optimizeDeps: {
			// The scanner must share the app's Svelte runtime when mounted from client init.
			exclude: ['ai-music-js', 'kokoro-js', 'phonemizer', 'svelte-render-scan'],
			include: [
				'@ricky0123/vad-web/dist/models/silero',
				'@lucide/svelte/icons/maximize',
				'@lucide/svelte/icons/minimize',
				'@lucide/svelte/icons/scan',
				'@lucide/svelte/icons/volume-1',
				'@lucide/svelte/icons/volume-2',
				'@lucide/svelte/icons/volume-x',
				'@lucide/svelte/icons/zoom-in',
				'@lucide/svelte/icons/zoom-out',

				'@huggingface/transformers',
				// Imported lazily by the video editor; discovering it mid-run reloads the
				// browser tests and hangs their batch.
				'onnxruntime-web',
				// Only a worker imports this one, so the scanner never sees it.
				'onnxruntime-web/wasm',
				// Imported lazily by telemetry, for the same reason.
				'posthog-js/dist/posthog-recorder',
				'@lucide/svelte/icons/align-left',
				'@lucide/svelte/icons/alert-circle',
				'@lucide/svelte/icons/arrow-right',
				'@lucide/svelte/icons/camera',
				'@lucide/svelte/icons/calendar-clock',
				'@lucide/svelte/icons/check',
				'@lucide/svelte/icons/check-circle-2',
				'@lucide/svelte/icons/chevron-down',
				'@lucide/svelte/icons/chevron-right',
				'@lucide/svelte/icons/chevron-up',
				'@lucide/svelte/icons/circle-alert',
				'@lucide/svelte/icons/circle-off',
				'@lucide/svelte/icons/clipboard-paste',
				'@lucide/svelte/icons/columns-2',
				'@lucide/svelte/icons/copy',
				'@lucide/svelte/icons/cloud',
				'@lucide/svelte/icons/diamond-minus',
				'@lucide/svelte/icons/eye',
				'@lucide/svelte/icons/external-link',
				'@lucide/svelte/icons/file-audio',
				'@lucide/svelte/icons/film',
				'@lucide/svelte/icons/folder',
				'@lucide/svelte/icons/folder-plus',
				'@lucide/svelte/icons/headphones',
				'@lucide/svelte/icons/image',
				'@lucide/svelte/icons/image-plus',
				'@lucide/svelte/icons/images',
				'@lucide/svelte/icons/laugh',
				'@lucide/svelte/icons/library',
				'@lucide/svelte/icons/layout-grid',
				'@lucide/svelte/icons/layers-3',
				'@lucide/svelte/icons/link',
				'@lucide/svelte/icons/list',
				'@lucide/svelte/icons/loader-2',
				'@lucide/svelte/icons/loader-circle',
				'@lucide/svelte/icons/mic',
				'@lucide/svelte/icons/minus',
				'@lucide/svelte/icons/more-horizontal',
				'@lucide/svelte/icons/palette',
				'@lucide/svelte/icons/pause',
				'@lucide/svelte/icons/pipette',
				'@lucide/svelte/icons/play',
				'@lucide/svelte/icons/plus',
				'@lucide/svelte/icons/refresh-cw',
				'@lucide/svelte/icons/save',
				'@lucide/svelte/icons/search',
				'@lucide/svelte/icons/search-x',
				'@lucide/svelte/icons/scissors',
				'@lucide/svelte/icons/send',
				'@lucide/svelte/icons/settings-2',
				'@lucide/svelte/icons/smartphone',
				'@lucide/svelte/icons/snowflake',
				'@lucide/svelte/icons/sparkles',
				'@lucide/svelte/icons/square',
				'@lucide/svelte/icons/upload',
				'@lucide/svelte/icons/ungroup',
				'@lucide/svelte/icons/trash-2',
				'@lucide/svelte/icons/triangle-alert',
				'@lucide/svelte/icons/video',
				'@lucide/svelte/icons/wand-sparkles',
				'@lucide/svelte/icons/x'
			]
		},
		server: {
			fs: {
				allow: [searchForWorkspaceRoot(frontendRoot), ...dependencyRoots]
			},
			proxy: devProxy(process.env.OPENPOST_DEV_BACKEND_URL)
		},
		worker: {
			format: 'es',
			plugins: () =>
				svelte({
					dynamicCompileOptions: ({ filename }) =>
						filename.includes('node_modules') ? undefined : { runes: true }
				})
		}
	};
	// SvelteKit sets publicDir itself and rejects any value it would override, even
	// undefined. Vitest drops its compile plugin and needs the directory named.
	if (isVitest) config.publicDir = 'static';
	return config;
});
