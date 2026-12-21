import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const svelteKitTestPlugins = (
	await sveltekit({
		dynamicCompileOptions: ({ filename }) =>
			filename.includes('node_modules') ? undefined : { runes: true }
	})
)
	.flat()
	.filter((plugin) => plugin.name !== 'vite-plugin-sveltekit-compile');

const testProjectWatcherPlugin: Plugin = {
	name: 'openpost-marketing-vitest-watcher',
	enforce: 'post',
	configResolved(config) {
		config.server.watch = null;
	}
};

export default defineConfig({
	root: import.meta.dirname,
	test: {
		expect: { requireAssertions: true },
		projects: [
			{
				test: {
					name: 'server',
					include: ['src/**/*.test.ts'],
					exclude: ['src/**/*.svelte.test.ts']
				}
			},
			{
				plugins: [tailwindcss(), ...svelteKitTestPlugins, testProjectWatcherPlugin],
				define: {
					'import.meta.env.VITE_OPENPOST_REVISION': JSON.stringify(
						process.env.VITE_OPENPOST_REVISION || process.env.CF_PAGES_COMMIT_SHA || ''
					)
				},
				optimizeDeps: {
					entries: ['src/**/*.svelte.test.ts'],
					exclude: ['@testing-library/svelte-core', 'vitest-browser-svelte']
				},
				resolve: {
					// Browser tests assert layout and semantics without needing bundled woff2 files.
					alias: [
						{
							find: /^@fontsource(-variable)?(\/.*)?$/,
							replacement: fileURLToPath(
								new URL('../web/src/lib/test-stubs/fontsource-stub.css', import.meta.url)
							)
						}
					]
				},
				test: {
					name: 'browser',
					browser: {
						enabled: true,
						provider: playwright({
							launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
						}),
						instances: [{ browser: 'chromium', headless: true }]
					},
					include: ['src/**/*.svelte.test.ts']
				}
			}
		]
	}
});
