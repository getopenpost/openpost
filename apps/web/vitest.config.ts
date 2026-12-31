import { sveltekit } from '@sveltejs/kit/vite';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import type { CDPSession, Page } from 'playwright';
import type { Plugin, PluginOption } from 'vite';
import { defineConfig, type TestProjectConfiguration } from 'vitest/config';
import { staleTranslations } from '../../scripts/ensure-i18n.mjs';
import { releaseHighlights } from '../../scripts/release-highlights.ts';
import { ownLanguagePlugin } from './src/lib/build/own-language.ts';
import { paraglideTestMaps } from './scripts/paraglide-test-maps.mjs';

const localNodeWorkers = Math.min(4, Math.max(2, Math.floor(os.cpus().length / 2)));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const serverSvelteKitPlugins = (
	await sveltekit({
		dynamicCompileOptions: ({ filename }) =>
			filename.includes('node_modules') ? undefined : { runes: true }
	})
)
	.flat()
	.filter((plugin) => plugin.name !== 'vite-plugin-sveltekit-compile');
const serverWatcherPlugin: Plugin = {
	name: 'openpost-vitest-server-watcher',
	enforce: 'post',
	configResolved(config) {
		config.server.watch = null;
	}
};

const requestedProjects = process.argv.flatMap((argument, index, all) =>
	argument === '--project'
		? [all[index + 1]]
		: argument.startsWith('--project=')
			? [argument.slice('--project='.length)]
			: []
);
const serverOnly =
	requestedProjects.length > 0 && requestedProjects.every((name) => name === 'server');

async function translationPlugins(): Promise<PluginOption[]> {
	// A watcher needs the plugin to compile later edits.
	if (process.argv.includes('run') && staleTranslations(repoRoot) === null) return [];
	const { paraglideVitePlugin } = await import('@inlang/paraglide-js');
	return [
		// SAFETY: paraglideVitePlugin returns a Vite-compatible plugin, but its package type is not assignable to this Vite version.
		paraglideVitePlugin({
			project: './project.inlang',
			outputStructure: 'locale-modules'
		}) as PluginOption
	];
}

const chromiumExecutablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const runRealMusicModel = process.env.VITE_OPENPOST_REAL_MUSIC_TEST === '1';
// Use Chromium's supported GPU backends. Forcing experimental WebGPU on a
// software-only runner can lose unrelated Canvas2D and WebGL contexts.
// On macOS, Metal-accelerated 2D canvas rounds premultiplied alpha by ±1/255
// differently from offscreen CPU Skia, breaking exact pixel-digest parity
// between live DOM canvases and static exports; keep 2D canvas on CPU while
// leaving WebGL/WebGPU intact.
const browserArgs: string[] =
	process.platform === 'darwin' ? ['--disable-accelerated-2d-canvas'] : [];
const deviceScaleSessions = new WeakMap<Page, CDPSession>();
const browserTestFiles = ['src/**/*.svelte.{test,spec}.{js,ts}'];
const dialogTestFiles = [
	'src/**/*delete-dialog.svelte.{test,spec}.{js,ts}',
	'src/**/delete-account-dialog.svelte.{test,spec}.{js,ts}'
];
const componentTestSuite = process.env.OPENPOST_COMPONENT_TEST_SUITE;
const generatedTestMaps = paraglideTestMaps(fileURLToPath(new URL('../..', import.meta.url)));
if (runRealMusicModel) browserArgs.push('--unlimited-storage');

// Loads Playwright and the whole application config, so a run of only the server
// tests does without it.
async function clientProject(): Promise<TestProjectConfiguration> {
	const { defineBrowserCommand, playwright } = await import('@vitest/browser-playwright');
	return {
		extends: './vite.config.ts',
		plugins: [generatedTestMaps.plugin],
		optimizeDeps: {
			// Scan the linked UI output before mounting tests, avoiding optimizer reloads.
			entries: [...browserTestFiles, '../../packages/ui/dist/**/*.{js,svelte}'],
			// Keep wrapper components and their mount helpers on the same Svelte runtime.
			exclude: ['@testing-library/svelte-core', 'vitest-browser-svelte'],
			// Prebundle browser test dependencies so fresh CI runners do not trigger
			// mid-test Vite optimizer reloads.
			include: [
				'gifenc',
				'bits-ui',
				'@tanstack/svelte-query',
				'openapi-fetch',
				'posthog-js',
				'tabbable',
				'tailwind-merge',
				'tailwind-variants',
				'zod'
			]
		},
		resolve: {
			// Browser tests assert computed font-family names, which resolve
			// from declarations without font files. Stub the ~30 bundled
			// families so each test file does not flood the Vite dev server
			// with thousands of woff2 requests. Production is unaffected.
			alias: [
				{
					find: /^@fontsource(-variable)?(\/.*)?$/,
					replacement: fileURLToPath(
						new URL('./src/lib/test-stubs/fontsource-stub.css', import.meta.url)
					)
				}
			]
		},
		test: {
			name: 'client',
			retry: Number(process.env.OPENPOST_VITEST_BROWSER_RETRIES ?? 1),
			// SvelteKit, media workers, codecs, and GPU suites share one Vite module
			// runner and Chromium process. Serial files so teardown cannot invalidate
			// the runner while a worker-backed media request is still settling.
			maxWorkers: 1,
			browser: {
				enabled: true,
				commands: {
					setDeviceScaleFactor: defineBrowserCommand(async ({ page }, scale: number | null) => {
						let session = deviceScaleSessions.get(page);
						if (scale === null) {
							if (session) {
								await session.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
								await session.send('Emulation.setEmulatedMedia', { media: '' }).catch(() => {});
								await session.detach().catch(() => {});
								deviceScaleSessions.delete(page);
							}
							return;
						}
						if (!session) {
							session = await page.context().newCDPSession(page);
							deviceScaleSessions.set(page, session);
						}
						const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
						await session.send('Emulation.setDeviceMetricsOverride', {
							...viewport,
							deviceScaleFactor: scale,
							mobile: false
						});
						// CDP metrics alone do not notify resolution MediaQueryList listeners.
						await session.send('Emulation.setEmulatedMedia', { media: 'screen' });
						await session.send('Emulation.setEmulatedMedia', { media: '' });
					}),
					dragPointer: defineBrowserCommand(
						async (
							{ page, iframe },
							selector: string,
							dx: number,
							dy: number,
							options?: { cancel?: boolean }
						) => {
							const bounds = await iframe.locator(selector).boundingBox();
							if (!bounds) throw new Error('Pointer drag target is not visible');
							const x = bounds.x + bounds.width / 2;
							const y = bounds.y + bounds.height / 2;
							await page.mouse.move(x, y);
							await page.mouse.down();
							try {
								await page.mouse.move(x + dx, y + dy, { steps: 8 });
								if (options?.cancel) await page.keyboard.press('Escape');
							} finally {
								await page.mouse.up();
							}
						}
					)
				},
				// The interactive runner scales its iframe into a sidebar. Headless
				// fixtures need their actual viewport for layout and video playback.
				ui: runRealMusicModel,
				provider: playwright({
					launchOptions: {
						channel: chromiumExecutablePath ? undefined : 'chromium',
						executablePath: chromiumExecutablePath,
						args: browserArgs
					}
				}),
				instances: [{ browser: 'chromium', headless: !runRealMusicModel }]
			},
			include:
				componentTestSuite === 'routes'
					? ['src/routes/**/*.svelte.{test,spec}.{js,ts}']
					: componentTestSuite === 'dialogs'
						? dialogTestFiles
						: browserTestFiles,
			exclude: [
				'src/lib/server/**',
				...(componentTestSuite === 'components' ? ['src/routes/**', ...dialogTestFiles] : [])
			]
		}
	};
}

export default defineConfig({
	test: {
		expect: { requireAssertions: true },
		reporters: [
			process.env.OPENPOST_AGENT_OUTPUT === '1' ? 'agent' : 'default',
			generatedTestMaps.reporter
		],
		projects: [
			...(serverOnly ? [] : [await clientProject()]),
			{
				// Node server tests only need Svelte/SvelteKit module resolution and
				// compiled Paraglide locale modules, not Tailwind CSS, PWA
				// service-worker generation, or PDF static-copy scans.
				plugins: [
					...serverSvelteKitPlugins,
					...(await translationPlugins()),
					ownLanguagePlugin({ everyLanguage: [] }),
					serverWatcherPlugin
				],
				define: {
					__OPENPOST_RELEASES__: JSON.stringify(releaseHighlights(repoRoot)),
					'import.meta.env.VITE_APP_MODE': JSON.stringify(process.env.VITE_APP_MODE || 'web')
				},
				resolve: { dedupe: ['@codemirror/state', '@codemirror/view'] },
				test: {
					name: 'server',
					environment: 'node',
					// Disabling per-file re-isolation cuts the suite from ~90s to ~12s, so test
					// files in one worker share module instances, and which files share a
					// worker changes from run to run. A module that registers global state when
					// imported, or a vi.mock of a module another file already loaded, therefore
					// fails some unrelated test at random. Inject dependencies instead of mocking
					// modules, register app-wide state at startup rather than on import, and
					// restore whatever a test installs.
					pool: 'threads',
					isolate: false,
					unstubGlobals: true,
					unstubEnvs: true,
					// Bound local worker threads so large app imports use available cores without swapping.
					maxWorkers: process.env.CI ? undefined : localNodeWorkers,
					server: {
						deps: {
							// Generated Paraglide modules are plain ESM JS (~50 MB across all locales).
							// Externalizing them lets Node import them natively instead of running
							// Vite's SSR transform and sourcemap pipeline in every worker thread.
							external: [/[\\/]src[\\/]lib[\\/]paraglide[\\/]/]
						}
					},
					include: ['src/**/*.{test,spec}.{js,ts}', '../../packages/ui/tests/**/*.test.ts'],
					exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
				}
			}
		]
	}
});
