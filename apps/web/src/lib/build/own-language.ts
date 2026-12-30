import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Plugin } from 'vite';

export const languageModule = 'virtual:openpost-language';
const generated = /\/src\/lib\/paraglide\/messages\/([^/]+)\.js$/;

const comments = /\/\*\*.*?\*\//gs;
const translatedLine = /^\tif \(locale === "([\w-]+)"\) return (.+)$/gm;
const message =
	/^(.*?)^((?:export )?const ([\w$]+) =\s*)\(\((i|inputs)( = \{\})?, options = \{\}\) => \{\n(?:\tvoid inputs;\n)?\tconst locale = [^\n]+\n((?:\tif \(locale === [^\n]+\n)*)\treturn (.+)\n\}\);(.*)$/ms;
const usesEnglish = Symbol('English');
const withoutMap = { mappings: '' } as const;
const text = /^\s*\((.*)\)\s*$/;

interface Message {
	/** The module with its English text and a lookup for every other language. */
	code: (position: number) => string;
	/** JavaScript for the text of each other language. English fallbacks are left out. */
	translations: Map<string, string>;
}

/** Splits one compiled Paraglide message. Anything unfamiliar returns null and ships whole. */
export function splitMessage(source: string): Message | null {
	const match = message.exec(source.replace(comments, ''));
	if (!match) return null;
	const [, before, declaration, , input, fallback = '', lines, last, after] = match;
	// A text is written in place or in a constant, which may point on to another language's.
	const find = (expression: string): string | typeof usesEnglish | undefined => {
		let name = /^\s*(\w+)\((?:i|inputs)\)$/.exec(expression)?.[1];
		if (!name) return text.exec(expression)?.[1];
		for (;;) {
			if (name.startsWith('en_') && expression !== last) return usesEnglish;
			const next: string | undefined = new RegExp(`^const ${name} = (\\w+);$`, 'm').exec(
				before
			)?.[1];
			if (!next) break;
			name = next;
		}
		return new RegExp(
			`^const ${name} =\\s*\\(i?\\) => \\{\\n\\treturn\\s+\\((.*)\\)\\n\\};`,
			'm'
		).exec(before)?.[1];
	};
	const english = find(last);
	if (typeof english !== 'string') return null;
	const inputName = english.includes('i?.') ? 'i' : input;
	const translations = new Map<string, string>();
	const translatedLines = [...lines.matchAll(translatedLine)];
	if (translatedLines.length !== lines.split('\n').length - 1) return null;
	for (const [, locale, expression] of translatedLines) {
		const found = find(expression);
		if (found === undefined) return null;
		if (found === usesEnglish) continue;
		translations.set(locale, found.includes('i?.') ? `(i) => ${found}` : found);
	}
	return {
		translations,
		code: (position) =>
			`import { translated } from '${languageModule}';\n${declaration}(${inputName}${fallback}, options) => translated(${position}, ${inputName}, options) ?? (${english});${after}`
	};
}

/**
 * Paraglide compiles every language into every message, so a page would download fifteen
 * languages to show one. Production builds keep English in place and put each other
 * language in a file of its own, which hooks.client.ts loads before the app renders.
 *
 * `everyLanguage` names the files that compare text against all languages at once. The
 * messages they mention keep all of them.
 */
export function ownLanguagePlugin({ everyLanguage }: { everyLanguage: string[] }): Plugin {
	let root = '';
	let building = false;
	let work: Promise<{ code: Map<string, string>; languages: Map<string, string> }> | undefined;

	async function split() {
		const directory = path.join(root, 'src/lib/paraglide/messages');
		const whole = new Set<string>();
		for (const file of everyLanguage)
			for (const [, key] of (await readFile(path.join(root, file), 'utf8')).matchAll(/\bm\.(\w+)/g))
				whole.add(key);
		const names = (await readdir(directory))
			.filter((file) => file.endsWith('.js') && file !== '_index.js')
			.map((file) => file.slice(0, -3))
			.sort();
		const code = new Map<string, string>();
		const lists = new Map<string, string[]>();
		let position = 0;
		for (const name of names) {
			if (whole.has(name)) continue;
			const parts = splitMessage(await readFile(path.join(directory, `${name}.js`), 'utf8'));
			if (!parts) continue;
			code.set(name, parts.code(position));
			for (const [locale, translation] of parts.translations) {
				if (!lists.has(locale)) lists.set(locale, []);
				lists.get(locale)![position] = translation;
			}
			position++;
		}
		// A new Paraglide layout must not quietly bring all languages back.
		if (code.size < names.length * 0.95)
			throw new Error(`Only ${code.size} of ${names.length} messages could be split by language`);
		const languages = new Map(
			[...lists].map(([locale, list]) => [
				locale,
				`export default [${Array.from(list, (entry) => entry ?? '').join(',')},];`
			])
		);
		return { code, languages };
	}

	return {
		name: 'openpost-own-language',
		enforce: 'pre',
		configResolved(config) {
			root = config.root;
			building = config.command === 'build';
		},
		resolveId(id) {
			if (id === languageModule || id.startsWith(`${languageModule}/`)) return `\0${id}`;
		},
		async load(id) {
			if (id === `\0${languageModule}`) {
				// The dev server and the prerenderer use Paraglide's own output.
				if (!building) return 'export async function loadLanguage() {}';
				const { languages } = await (work ??= split());
				const loaders = [...languages.keys()].map(
					(locale) => `${JSON.stringify(locale)}: () => import('${languageModule}/${locale}')`
				);
				return `const loaders = { ${loaders.join(', ')} };
let words;
export async function loadLanguage(locale) { words = (await loaders[locale]?.())?.default; }
export function translated(position, inputs) {
	const word = words?.[position];
	return typeof word === 'function' ? word(inputs) : word;
}`;
			}
			if (id.startsWith(`\0${languageModule}/`))
				return (await (work ??= split())).languages.get(id.slice(languageModule.length + 2));
		},
		async transform(source, id, options) {
			if (options?.ssr) return;
			const name = generated.exec(id.replaceAll('\\', '/'))?.[1];
			// The dev server puts source maps in the files. For these that is hundreds of megabytes,
			// which the page and each of its workers hold for as long as they live.
			if (!building) return name ? { code: source, map: withoutMap } : undefined;
			const code = name && (await (work ??= split())).code.get(name);
			if (code) return { code, map: null };
		}
	};
}
