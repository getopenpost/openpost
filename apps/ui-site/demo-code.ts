import { readFile } from 'node:fs/promises';
import { createHighlighter, createCssVariablesTheme } from 'shiki';
import type { Plugin } from 'vite';

const theme = createCssVariablesTheme({ name: 'openpost', variablePrefix: '--code-' });
const suffix = '?code';
// A name of its own, so the Svelte compiler does not take the source for a component.
const prefix = '\0demo-code:';

/**
 * `demo.svelte?code` is the demo's own source, highlighted while the site builds. What a page
 * shows as code is therefore the file that draws the demo above it.
 */
export function demoCode(): Plugin {
	let highlighter: ReturnType<typeof createHighlighter> | undefined;
	return {
		name: 'openpost-demo-code',
		enforce: 'pre',
		async resolveId(id, importer) {
			if (!id.endsWith(suffix)) return;
			const file = await this.resolve(id.slice(0, -suffix.length), importer);
			return file && `${prefix}${file.id}.js`;
		},
		async load(id) {
			if (!id.startsWith(prefix)) return;
			const file = id.slice(prefix.length, -'.js'.length);
			this.addWatchFile(file);
			const text = (await readFile(file, 'utf8')).trim().replaceAll('\t', '  ');
			highlighter ??= createHighlighter({ themes: [theme], langs: ['svelte'] });
			const html = (await highlighter).codeToHtml(text, { lang: 'svelte', theme: 'openpost' });
			return { code: `export default ${JSON.stringify({ text, html })}`, moduleType: 'js' };
		}
	};
}
