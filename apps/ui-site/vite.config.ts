import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { demoCode } from './demo-code.ts';
import { pdfPreviewAssets } from '../../packages/social-preview/pdf-assets.ts';
import { cssTarget } from '../../packages/ui/css-target.ts';
import { releaseHighlights } from '../../scripts/release-highlights.ts';

const messages = /\/apps\/web\/src\/lib\/paraglide\/messages\/_index\.js$/;
const appModules = new Map([
	// The app's language files and its installed copy belong to its own build.
	['virtual:openpost-language', 'export async function loadLanguage() {}'],
	['virtual:pwa-register', 'export function registerSW() { return async () => {}; }']
]);

const dynamicCompileOptions = ({ filename }: { filename: string }) =>
	filename.includes('node_modules') ? undefined : { runes: true };

/** The example pages are the app's own pages. These stand in for what only the app's build has. */
function appPages(): Plugin {
	return {
		name: 'openpost-app-pages',
		enforce: 'pre',
		resolveId(id, importer) {
			if (appModules.has(id)) return `\0${id}`;
			// The site is in English, so the other fourteen languages stay out of the download.
			if (importer && messages.test(importer.replaceAll('\\', '/')) && /^\.\/[\w-]+\.js$/.test(id))
				return this.resolve('./en.js', importer, { skipSelf: true });
		},
		load(id) {
			if (id.startsWith('\0')) return appModules.get(id.slice(1));
		}
	};
}

/**
 * Speech models need tens of megabytes of runtime, more than the host takes in one file, and no
 * example can listen to anyone.
 */
function withoutSpeechModels(): Plugin {
	return {
		name: 'openpost-without-speech-models',
		generateBundle(_, bundle) {
			for (const file of Object.keys(bundle))
				if (/\/(?:ort-|silero_)[^/]+\.(?:wasm|onnx)$/.test(file)) delete bundle[file];
		}
	};
}

export default defineConfig({
	plugins: [
		appPages(),
		demoCode(),
		withoutSpeechModels(),
		pdfPreviewAssets(),
		tailwindcss(),
		sveltekit({
			dynamicCompileOptions,
			adapter: adapter({ pages: 'dist', assets: 'dist', fallback: '404.html', strict: false })
		})
	],
	define: {
		__OPENPOST_RELEASES__: JSON.stringify(
			releaseHighlights(fileURLToPath(new URL('../..', import.meta.url)))
		),
		'import.meta.env.VITE_APP_MODE': JSON.stringify('web')
	},
	resolve: { dedupe: ['@codemirror/state', '@codemirror/view', 'svelte'] },
	build: { cssTarget },
	ssr: { noExternal: ['bits-ui'] },
	worker: {
		format: 'es',
		plugins: () => [svelte({ dynamicCompileOptions }), withoutSpeechModels()]
	},
	server: { fs: { allow: ['../..'] } }
});
