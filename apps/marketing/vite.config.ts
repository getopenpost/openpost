import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import adapter from '@sveltejs/adapter-static';
import { pdfPreviewAssets } from '../../packages/social-preview/pdf-assets.ts';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { postHogSourceMaps } from '../../scripts/posthog-source-maps.ts';

// FMT-03 (#393): marketing ships no messages and bundles no paraglide runtime,
// so it must not own a generator for apps/web/src/lib/paraglide. Web's
// `generate:i18n` is the single writer; marketing only reads web's lib
// components through its #lib/* subpath import.
const sourceMaps = postHogSourceMaps('marketing');

let cachedLucideState: { iconSubpaths: Map<string, string>; ssrLogoIconMap: string } | undefined;

function getLucideState() {
	if (cachedLucideState) return cachedLucideState;
	const require = createRequire(import.meta.url);
	const lucideDist = path.dirname(require.resolve('@lucide/svelte'));
	const iconSubpaths = new Map<string, string>();
	for (const relativeFile of [
		'icons/index.js',
		'aliases/aliases.js',
		'aliases/prefixed.js',
		'aliases/suffixed.js'
	]) {
		const source = readFileSync(path.join(lucideDist, relativeFile), 'utf8');
		for (const match of source.matchAll(
			/\bdefault\s+as\s+([A-Za-z0-9_$]+)\s*\}\s*from\s*['"](?:\.\/|\.\.\/icons\/)([a-z0-9-]+)\.(?:svelte|js)['"]/gu
		)) {
			iconSubpaths.set(match[1], `@lucide/svelte/icons/${match[2]}`);
		}
	}
	const keys = readdirSync(path.join(lucideDist, 'icons'))
		.filter((name) => name.endsWith('.svelte'))
		.sort()
		.map((name) => `../../../../../../node_modules/@lucide/svelte/dist/icons/${name}`);
	const ssrLogoIconMap = `(() => { const pending = new Promise(() => {}); const load = () => pending; return Object.fromEntries(${JSON.stringify(keys)}.map((k) => [k, load])); })()`;
	cachedLucideState = { iconSubpaths, ssrLogoIconMap };
	return cachedLucideState;
}

// Rewrites `@lucide/svelte` barrel imports to exact icon subpaths (avoiding
// ~1,760 JS barrel/alias modules in both SSR and client builds) and stubs the
// LogoMaker SSR-only icon glob whose pending `{#await}` tiles never resolve
// during static prerendering. Rolldown's native `filter` keeps this hook off
// unrelated modules (including worker bundles), and the client bundle still
// compiles every lazy icon unchanged.
function lucideBuildOptimizations(): Plugin {
	const barrelImport =
		/(^|\n)([ \t]*)import\s*\{([^}]+)\}\s*from\s*(['"])@lucide\/svelte(?:\/icons)?\4\s*;?/gu;
	const logoGlobPattern =
		/import\.meta\.glob(?:<[^>]+>)?\(\s*['"]\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/node_modules\/@lucide\/svelte\/dist\/icons\/\*\.svelte['"]\s*\)/u;
	return {
		name: 'openpost-lucide-build-optimizations',
		apply: 'build',
		enforce: 'pre',
		transform: {
			filter: {
				id: { exclude: /node_modules/ },
				code: /@lucide\/svelte/
			},
			handler(code, id) {
				const { iconSubpaths, ssrLogoIconMap } = getLucideState();
				const normalizedId = id.replaceAll('\\', '/');
				if (
					this.environment?.name === 'ssr' &&
					normalizedId.endsWith('/logo-icons.ts') &&
					logoGlobPattern.test(code)
				) {
					return { code: code.replace(logoGlobPattern, ssrLogoIconMap), map: null };
				}
				let changed = false;
				const rewritten = code.replace(
					barrelImport,
					(statement, leading: string, indent: string, specifiers: string) => {
						const direct: string[] = [];
						const remaining: string[] = [];
						for (const raw of specifiers.split(',')) {
							const trimmed = raw.trim();
							if (!trimmed) continue;
							const match = /^([A-Za-z0-9_$]+)(?:\s+as\s+([A-Za-z0-9_$]+))?$/u.exec(trimmed);
							const subpath = match ? iconSubpaths.get(match[1]) : undefined;
							if (match && subpath) {
								direct.push(
									`${indent}import ${match[2] ?? match[1]} from ${JSON.stringify(subpath)};`
								);
							} else {
								remaining.push(trimmed);
							}
						}
						if (direct.length === 0) return statement;
						changed = true;
						if (remaining.length > 0) {
							direct.push(`${indent}import { ${remaining.join(', ')} } from '@lucide/svelte';`);
						}
						return `${leading}${direct.join('\n')}`;
					}
				);
				return changed ? { code: rewritten, map: null } : null;
			}
		}
	};
}

export default defineConfig(({ isSsrBuild }) => ({
	plugins: [
		lucideBuildOptimizations(),
		pdfPreviewAssets(),
		tailwindcss(),
		sveltekit({
			dynamicCompileOptions: ({ filename }) =>
				filename.includes('node_modules') ? undefined : { runes: true },
			inlineStyleThreshold: Number.MAX_SAFE_INTEGER,
			adapter: adapter({ pages: 'dist', assets: 'dist', strict: true })
		}),
		...sourceMaps.plugins
	],
	define: {
		'import.meta.env.VITE_OPENPOST_REVISION': JSON.stringify(
			process.env.VITE_OPENPOST_REVISION || process.env.CF_PAGES_COMMIT_SHA || ''
		)
	},
	build: {
		sourcemap: sourceMaps.enabled && !isSsrBuild ? 'hidden' : false
	},
	ssr: {
		noExternal: ['bits-ui', '@openpost/platform-text']
	}
}));
