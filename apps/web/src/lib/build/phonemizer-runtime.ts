import type { Plugin } from 'vite';

const PHONEMIZER_MODULE_SUFFIX = '/node_modules/phonemizer/dist/phonemizer.js';

/**
 * Preserve Emscripten initialization side effects that the production optimizer
 * removes. The runtime loads on the first call, not when this wrapper evaluates.
 */
export function phonemizerRuntimePlugin(): Plugin {
	return {
		name: 'openpost-phonemizer-runtime',
		apply: 'build',
		enforce: 'pre',
		transform(code, id) {
			if (!id.replaceAll('\\', '/').endsWith(PHONEMIZER_MODULE_SUFFIX)) return null;
			const reference = this.emitFile({
				type: 'asset',
				name: 'phonemizer-runtime.mjs',
				source: code
			});
			return {
				code: `
    let runtime;
    const load = () => (runtime ??= import(/* @vite-ignore */ import.meta.ROLLUP_FILE_URL_${reference}));
    export async function list_voices(...args) { return (await load()).list_voices(...args); }
    export async function phonemize(...args) { return (await load()).phonemize(...args); }
   `,
				map: null
			};
		}
	};
}
